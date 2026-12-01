# Mica Privacy Policy

Last updated: 2026-11-27

Mica is a Pebble AI assistant designed around user-configured providers. It
does not operate a Mica-hosted AI, analytics, account, or subscription backend.

## Data stored on the phone

The Pebble phone app stores Mica settings locally, including API keys, model
and endpoint settings, optional profile notes, usage estimates, and local
conversation state. API keys stay on the phone (they are not transmitted to the
watch) and are used to authenticate requests to the provider selected by the
user. Do not share a phone backup or settings export containing credentials.

## AI requests

When the user submits a prompt, Mica sends the prompt and relevant conversation
or tool context from the phone to the selected AI provider or custom endpoint.
Depending on the enabled features, this can include profile notes, location
context, and local watch health metrics (see below). The provider's own terms
and privacy policy apply. Mica supports Google Gemini, Anthropic Claude, and
OpenAI-compatible endpoints, including user-selected local servers.

The optional Android companion, if separately installed and selected, processes
requests through that companion. Its additional permissions and third-party
account access require separate review and consent; the Mica PBW does not itself
grant Google account access.

## Watch health data (AI Coach / Daily brief)

When you explicitly trigger Daily brief or ask a personal health question
handled by the AI Coach, Mica reads a snapshot of local Pebble Health data from
your watch (today's steps, active minutes, walked distance, last night's sleep
and restful sleep duration, heart rate, and recent 7-day workout count/timing)
and includes that snapshot in the prompt sent to your selected AI provider.
Health data is not collected in the background and is not sent to any Mica
server.

## Location, weather, and maps

Location use is optional and can be disabled in Mica settings. When disabled,
Mica does not query phone GPS and clears cached coordinates. When enabled and a
feature needs it, Mica may send:

- coordinates to Open-Meteo for weather;
- a place query or coordinates to Nominatim / OpenStreetMap-related services;
- coordinates to `staticmap.openstreetmap.de` to render a requested map; and
- location context to the selected AI provider when relevant to the request.

These recipients receive the IP address and technical request metadata visible
to their servers. Public services have their own logs and retention policies.

## Reminders and notifications

Mica uses the Pebble timeline and notification facilities to create reminders
requested by the user. Those facilities are provided by the installed Pebble
mobile/service stack and are subject to its policies.

## Diagnostics

Diagnostics logging is opt-in (disabled by default in settings). When enabled,
recent pipeline events are stored locally on the phone for troubleshooting and
can be cleared from Mica settings. API keys are never written to diagnostics.

## Network permissions

Mica requests Internet access for user-selected AI providers and related
features, local-network access for services such as Ollama or LM Studio, and
optional location, timeline, notification, and Android companion permissions.
A custom endpoint is controlled by the user; Mica cannot guarantee its privacy
or security practices. Plain-HTTP local endpoints should only be used on a
trusted network.

## Changes

Any privacy-impacting feature change should update this policy and the in-app
legal/location notices before release.
