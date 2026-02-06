# Laundry Meta Ads Voice Agent Wrapper

Single-use case voice agent for laundry stores running Meta Lead Ads.

Flow:
1. Meta Lead Ads webhook receives a new lead.
2. Server fetches lead details from Meta Graph.
3. Twilio places an outbound call to the lead.
4. Voice agent asks if they want to try the service.
5. If yes, human agent is notified via webhook and/or SMS/WhatsApp.

## Setup

1. Copy `.env.example` to `.env` and fill in values.
2. Install dependencies: `npm install`
3. Run: `npm start`

You must expose the server publicly (e.g., via a tunnel) and set `BASE_URL` to that URL.

## Meta Webhook

Configure the webhook URL in Meta as:
- Verify URL: `https://YOUR_DOMAIN/meta/webhook`
- Verify token: `META_VERIFY_TOKEN`

## Twilio

- Use a Twilio number capable of voice and SMS.
- Set the number in `TWILIO_FROM_NUMBER`.

## Notes

- Lead data is stored in memory. For production, use a database.
- If `OPENAI_API_KEY` is set, intent classification uses OpenAI; otherwise it uses simple keyword matching.
- Admin dashboard available at `/admin`.
