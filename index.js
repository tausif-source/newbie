import express from "express";
import dotenv from "dotenv";
import twilio from "twilio";

dotenv.config();

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json({ limit: "1mb" }));

const {
  PORT = 3000,
  BASE_URL,
  META_VERIFY_TOKEN,
  META_ACCESS_TOKEN,
  TWILIO_ACCOUNT_SID,
  TWILIO_AUTH_TOKEN,
  TWILIO_FROM_NUMBER,
  AGENT_NOTIFY_PHONE,
  AGENT_NOTIFY_WEBHOOK_URL,
  AGENT_NOTIFY_WHATSAPP,
  OPENAI_API_KEY,
  OPENAI_MODEL = "gpt-4o-mini",
} = process.env;

const twilioClient = TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN
  ? twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN)
  : null;

const leads = new Map();
const events = [];

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

// Meta Lead Ads webhook verification
app.get("/meta/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token && token === META_VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

// Meta Lead Ads webhook handler
app.post("/meta/webhook", async (req, res) => {
  try {
    const entries = req.body?.entry || [];
    for (const entry of entries) {
      const changes = entry?.changes || [];
      for (const change of changes) {
        if (change.field !== "leadgen") continue;
        const leadgenId = change?.value?.leadgen_id;
        if (!leadgenId) continue;
        const lead = await fetchLeadFromMeta(leadgenId);
        if (!lead || !lead.phone) continue;
        leads.set(leadgenId, { ...lead, status: "new", last_intent: null });
        events.unshift({
          at: new Date().toISOString(),
          type: "lead_received",
          lead_id: leadgenId,
          name: lead.name,
          phone: lead.phone,
        });
        await placeOutboundCall(leadgenId, lead);
      }
    }
    res.sendStatus(200);
  } catch (err) {
    console.error("Meta webhook error", err);
    res.sendStatus(500);
  }
});

app.get("/twiml/intro", (req, res) => {
  const leadId = req.query.lead_id;
  const lead = leads.get(leadId);

  const response = new twilio.twiml.VoiceResponse();
  const gather = response.gather({
    input: ["speech", "dtmf"],
    numDigits: 1,
    speechTimeout: "auto",
    action: `/twiml/handle-intent?lead_id=${encodeURIComponent(leadId)}`,
    method: "POST",
  });

  const name = lead?.name ? ` ${lead.name}` : "";
  gather.say(
    {
      voice: "alice",
    },
    `Hi${name}. This is German Laundry. You just requested info from our ad. We are offering 30% off for new customers. Our hours are 9 A M to 9 P M. Would you like to try our laundry pickup and delivery service? Press 1 or say yes to continue, or press 2 or say no.`
  );

  response.say({ voice: "alice" }, "No response received. We will follow up by text. Goodbye.");

  res.type("text/xml").send(response.toString());
});

app.post("/twiml/handle-intent", async (req, res) => {
  const leadId = req.query.lead_id;
  const lead = leads.get(leadId);
  const speech = (req.body.SpeechResult || "").toString();
  const digits = (req.body.Digits || "").toString();

  const intent = await classifyIntent({ speech, digits });
  if (lead) {
    leads.set(leadId, { ...lead, status: "contacted", last_intent: intent });
  }
  if (intent === "yes") {
    await notifyAgent({ lead, speech, leadId, intent: "yes" });
    events.unshift({
      at: new Date().toISOString(),
      type: "lead_yes",
      lead_id: leadId,
      name: lead?.name,
      phone: lead?.phone,
    });
  } else if (intent === "no") {
    events.unshift({
      at: new Date().toISOString(),
      type: "lead_no",
      lead_id: leadId,
      name: lead?.name,
      phone: lead?.phone,
    });
  }

  const response = new twilio.twiml.VoiceResponse();
  if (intent === "yes") {
    response.say({ voice: "alice" }, "Great. A human agent will reach out shortly. Thank you.");
  } else if (intent === "no") {
    response.say({ voice: "alice" }, "No problem. If you change your mind, just reply to our text. Goodbye.");
  } else {
    response.say({ voice: "alice" }, "Thanks. We will follow up soon. Goodbye.");
  }

  res.type("text/xml").send(response.toString());
});

app.get("/api/leads", (_req, res) => {
  const list = Array.from(leads.values()).sort((a, b) => {
    const atA = a?.created_time || "";
    const atB = b?.created_time || "";
    return atB.localeCompare(atA);
  });
  res.json({ leads: list, events });
});

app.get("/admin", (_req, res) => {
  res.type("html").send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>German Laundry - Lead Dashboard</title>
    <style>
      :root {
        --bg: #f3f0eb;
        --card: #ffffff;
        --ink: #1f1f1f;
        --accent: #0f4c81;
        --muted: #6b6b6b;
      }
      body {
        margin: 0;
        font-family: \"Georgia\", \"Times New Roman\", serif;
        background: var(--bg);
        color: var(--ink);
      }
      header {
        padding: 24px 20px;
        background: linear-gradient(120deg, #0f4c81, #0c2e4f);
        color: #fff;
      }
      h1 {
        margin: 0 0 6px 0;
        font-size: 24px;
        letter-spacing: 0.4px;
      }
      .sub {
        margin: 0;
        font-size: 14px;
        opacity: 0.9;
      }
      .wrap {
        padding: 20px;
        display: grid;
        gap: 16px;
      }
      .card {
        background: var(--card);
        border-radius: 10px;
        padding: 16px;
        box-shadow: 0 6px 16px rgba(0,0,0,0.08);
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 14px;
      }
      th, td {
        text-align: left;
        padding: 8px 6px;
        border-bottom: 1px solid #eee;
      }
      th {
        color: var(--muted);
        font-weight: 600;
      }
      .badge {
        display: inline-block;
        padding: 2px 8px;
        border-radius: 999px;
        background: #eef4f9;
        color: var(--accent);
        font-weight: 600;
        font-size: 12px;
      }
      .events {
        max-height: 240px;
        overflow: auto;
        font-size: 13px;
      }
      .event {
        padding: 6px 0;
        border-bottom: 1px dashed #eee;
      }
    </style>
  </head>
  <body>
    <header>
      <h1>German Laundry Lead Dashboard</h1>
      <p class="sub">Meta Ads leads + call outcomes</p>
    </header>
    <div class="wrap">
      <div class="card">
        <h2 style="margin:0 0 10px 0;font-size:18px;">Leads</h2>
        <div id="lead-table">Loading...</div>
      </div>
      <div class="card">
        <h2 style="margin:0 0 10px 0;font-size:18px;">Events</h2>
        <div class="events" id="events">Loading...</div>
      </div>
    </div>
    <script>
      async function load() {
        const res = await fetch('/api/leads');
        const data = await res.json();
        const leads = data.leads || [];
        const events = data.events || [];

        const table = [
          '<table>',
          '<thead><tr><th>Name</th><th>Phone</th><th>Status</th><th>Intent</th><th>Created</th></tr></thead>',
          '<tbody>',
          ...leads.map(l => {
            const created = l.created_time ? new Date(l.created_time).toLocaleString() : '';
            return `<tr><td>${l.name || ''}</td><td>${l.phone || ''}</td><td><span class="badge">${l.status || ''}</span></td><td>${l.last_intent || ''}</td><td>${created}</td></tr>`;
          }),
          '</tbody></table>'
        ].join('');
        document.getElementById('lead-table').innerHTML = table;

        document.getElementById('events').innerHTML = events.map(e => {
          const at = e.at ? new Date(e.at).toLocaleString() : '';
          return `<div class="event"><strong>${e.type}</strong> - ${e.name || ''} ${e.phone || ''}<div style="color:#6b6b6b;">${at}</div></div>`;
        }).join('');
      }
      load();
      setInterval(load, 8000);
    </script>
  </body>
</html>`);
});

async function fetchLeadFromMeta(leadgenId) {
  if (!META_ACCESS_TOKEN) {
    console.warn("Missing META_ACCESS_TOKEN; cannot fetch lead details.");
    return null;
  }
  const fields = [
    "created_time",
    "field_data",
    "ad_id",
    "adgroup_id",
    "campaign_id",
    "form_id",
    "platform",
  ].join(",");

  const url = `https://graph.facebook.com/v20.0/${leadgenId}?access_token=${encodeURIComponent(
    META_ACCESS_TOKEN
  )}&fields=${encodeURIComponent(fields)}`;

  const resp = await fetch(url);
  if (!resp.ok) {
    const text = await resp.text();
    console.error("Meta lead fetch failed", resp.status, text);
    return null;
  }
  const data = await resp.json();
  const fieldData = (data.field_data || []).reduce((acc, item) => {
    const key = item?.name;
    const value = Array.isArray(item?.values) ? item.values[0] : undefined;
    if (key) acc[key] = value;
    return acc;
  }, {});

  const lead = {
    id: leadgenId,
    name: fieldData.full_name || fieldData.name || "",
    email: fieldData.email || "",
    phone: fieldData.phone_number || fieldData.phone || "",
    form_id: data.form_id,
    ad_id: data.ad_id,
    adgroup_id: data.adgroup_id,
    campaign_id: data.campaign_id,
    created_time: data.created_time,
    platform: data.platform,
    raw: data,
  };

  return lead;
}

async function placeOutboundCall(leadId, lead) {
  if (!twilioClient || !TWILIO_FROM_NUMBER) {
    console.warn("Twilio not configured; skipping outbound call.");
    return;
  }
  if (!BASE_URL) {
    console.warn("BASE_URL missing; cannot construct TwiML URL.");
    return;
  }

  await twilioClient.calls.create({
    to: lead.phone,
    from: TWILIO_FROM_NUMBER,
    url: `${BASE_URL}/twiml/intro?lead_id=${encodeURIComponent(leadId)}`,
  });
}

async function classifyIntent({ speech, digits }) {
  const normalized = (speech || "").toLowerCase().trim();
  if (digits === "1") return "yes";
  if (digits === "2") return "no";

  if (!normalized) return "unknown";

  const yesTokens = ["yes", "yeah", "yep", "sure", "ok", "okay", "please", "interested", "sounds good"];
  const noTokens = ["no", "nope", "not interested", "don\'t", "do not", "stop", "later"];

  if (yesTokens.some((t) => normalized.includes(t))) return "yes";
  if (noTokens.some((t) => normalized.includes(t))) return "no";

  if (OPENAI_API_KEY) {
    try {
      const result = await classifyWithOpenAI(normalized);
      return result;
    } catch (err) {
      console.warn("OpenAI classify failed", err);
    }
  }

  return "unknown";
}

async function classifyWithOpenAI(text) {
  const resp = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      temperature: 0,
      messages: [
        {
          role: "system",
          content:
            "You classify intent as yes/no/unknown for a laundry service offer. Reply with exactly one of: yes, no, unknown.",
        },
        { role: "user", content: text },
      ],
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`OpenAI error ${resp.status}: ${errText}`);
  }

  const data = await resp.json();
  const content = data?.choices?.[0]?.message?.content?.trim()?.toLowerCase();
  if (content === "yes" || content === "no" || content === "unknown") return content;
  return "unknown";
}

async function notifyAgent({ lead, speech, leadId, intent }) {
  if (!lead) return;
  const payload = {
    intent,
    lead_id: leadId,
    name: lead.name,
    phone: lead.phone,
    email: lead.email,
    created_time: lead.created_time,
    ad_id: lead.ad_id,
    adgroup_id: lead.adgroup_id,
    campaign_id: lead.campaign_id,
    form_id: lead.form_id,
    platform: lead.platform,
    transcript: speech,
  };

  if (AGENT_NOTIFY_WEBHOOK_URL) {
    try {
      await fetch(AGENT_NOTIFY_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      console.warn("Agent webhook failed", err);
    }
  }

  if (AGENT_NOTIFY_PHONE && twilioClient && TWILIO_FROM_NUMBER) {
    const msg = `Laundry lead YES: ${lead.name || "(no name)"} ${lead.phone || ""} ${lead.email || ""}`;
    try {
      await twilioClient.messages.create({
        to: AGENT_NOTIFY_PHONE,
        from: TWILIO_FROM_NUMBER,
        body: msg,
      });
    } catch (err) {
      console.warn("Agent SMS failed", err);
    }
  }

  if (AGENT_NOTIFY_WHATSAPP && twilioClient && TWILIO_FROM_NUMBER) {
    const msg = `German Laundry lead YES: ${lead.name || "(no name)"} ${lead.phone || ""} ${lead.email || ""}`;
    try {
      await twilioClient.messages.create({
        to: AGENT_NOTIFY_WHATSAPP,
        from: `whatsapp:${TWILIO_FROM_NUMBER}`,
        body: msg,
      });
    } catch (err) {
      console.warn("Agent WhatsApp failed", err);
    }
  }
}

app.listen(PORT, () => {
  console.log(`Laundry meta voice agent running on port ${PORT}`);
});
