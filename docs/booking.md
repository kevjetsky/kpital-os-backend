# Online booking

The We-Fix-Consoles website's "Book online" page (`/book` in
we-fix-consoles-frontend-simple) books visits through this backend. It moved
here from a separate Cloudflare Worker (kpital-os-mcp, branch
`feature/booking-beta`), which is now switched off.

## How it works

- **Availability is the Slot Finder** (`src/slotFinder/service.js`): the
  owner's slot grid, buffer, home base and "home by" time from the Slot Finder
  settings, Google Calendar events, jobs booked in Kpital OS with a time, and
  Google Routes drive times. Booking adds two customer-facing rules on top
  (`src/booking/availability.js`): a 90-minute lead time, and online holds
  count as busy time. Every grid slot can be booked, the last one (9:00 PM)
  included, wherever the customer is in the area; to stop late finishes, set
  "home by" in the Slot Finder settings.
- **Service area: the owner's ZIP list** (`src/booking/service-zips.json`).
  The address is looked up (Census) and its ZIP code must be on the "in"
  list. Any other ZIP code ("out", or on neither list) gets "Sorry, we aren't
  serving this area right now" with the ZIP code and city. **Every address
  turned away is saved** (`bookingturnedaways`: one row per address with a
  count, ZIP, city, county, point, reason and lead source; typed text that
  could not be found too), and the owner sees them by ZIP code and as orange
  dots on the Areas screen (`GET /api/bookings/turned-away`, MCP
  `get_turned_away_demand`). Checks from before 2026-12-12 were loaded from
  the logs by ZIP code with `scripts/backfill-turned-away.mjs`.
  To change the area, replace the file (same format as the owner's export:
  `in` and `out` lists of `{ zip, city, county }`) and deploy. With an empty
  `in` list the old rule applies instead: at most `BOOKING_MAX_DRIVE_MIN`
  from home base. An address the lookup can't find gets "We couldn't find
  that address" (not the out-of-area answer).
- **Days list**: only days with at least one window that fits the customer's
  address on that day's route.
- **Drive times** are priced for a "typical day" (every leg at the same time of
  day tomorrow), so a week of days shares answers: a new address costs about
  20 to 30 Routes elements. The booking page stops asking Google at
  `BOOKING_MAPS_DAILY_CAP` elements a day because it shares the Google
  project's daily Routes limit with the Slot Finder (`src/booking/drive.js`).
  When that allowance or Google's own limit is used up, or Routes is down, the
  missing legs are estimated from the straight-line distance plus a quarter
  (log `booking_drive_fallback`), so the page keeps taking bookings; Google is
  then left alone for 15 minutes (2 after an outage).
- **Addresses** (`src/services/geoService.js`, `googleGeo.js`): with
  `GOOGLE_PLACES_API_KEY` set, suggestions are real addresses from Google
  Places (apartment numbers included), and a picked one is looked up by its
  place id; the suggestions and that lookup share a session token, which is how
  Google bills a search. A typed address is tried with the free Census first
  (without its apartment number, which is put back after), then Google's
  Geocoding API. Without the key: Census + Photon, as the record form had.
  Addresses that are not found count against their own hourly limit (30), not
  the 10 checks an hour.
- **Holds** live in MongoDB (`bookinglocks`) with a unique (account, slot)
  index, so two customers cannot take one time on any instance. A hold lasts 10
  minutes; a booked time is locked for 5 minutes, after which the calendar
  event decides.
- **A booking** is written calendar first, then the record; if the record
  cannot be saved, the event is removed again so no hidden booking blocks the
  time. It becomes a Google Calendar event on the owner's calendar (title
  "Service - Name", the address as location, blueberry, a 60-minute reminder,
  phone/device/service/notes/booking ID in the description) and a `bookings`
  record. The owner gets a push notification on their Kpital OS devices and an
  email.
- **Cancel link**: the customer's confirmation email has a "Cancel my visit"
  link, `/book/cancel#t=<token>` on the site they booked on. The token is
  signed (its own key, derived from `BOOKING_AREA_TOKEN_SECRET`), names the
  booking and stays valid until 14 days after the visit; it rides in the URL
  fragment, so it never reaches the website's server or analytics, and goes
  to the API in a POST body. Cancelling works until the visit starts: the
  record is marked cancelled (`cancelledBy: "customer"`), the calendar event
  comes off, the time opens up, and the owner gets a push and an email.
  Cancelling still works while new bookings are switched off.

## API

Public, for the website (`src/booking/routes.js`, mounted at
`/api/public/booking` with its own CORS for the website origins):

| Route | What |
| --- | --- |
| `GET /status` | enabled flag and which parts are live |
| `POST /suggest` `{ q }` | address suggestions as the customer types |
| `POST /check-area` `{ address, turnstileToken }` | in the service area? returns a 30-minute `areaToken` |
| `GET /days?areaToken=[&holdId=]` | days with a window that fits, and how many (the customer's own hold counts as open) |
| `GET /slots?areaToken=&date=[&holdId=]` | a day's windows |
| `POST /hold` `{ areaToken, start, replaceHoldId? }` | hold a window for 10 minutes |
| `POST /release` `{ areaToken, holdId }` | let go of the customer's own hold (same address only) |
| `POST /book` (header `Idempotency-Key`) | book a held window |
| `POST /manage` `{ token }` | the booking a cancel link is for (status, time, address, `canCancel`) |
| `POST /cancel` `{ token }` | the customer cancels it (`too_late` once the visit has started) |

Owner, signed in (`src/routes/bookings.js`): `GET /api/bookings` and
`POST /api/bookings/:bookingId/cancel` (removes the calendar event). From a
shell, with the deployment's environment:
`node scripts/cancel-booking.mjs WFC-XXXXXX`.

## Settings

Booking is off unless `BOOKING_ENABLED=true`. It also needs the Slot Finder's
`GOOGLE_CALENDAR_*`, `GOOGLE_CALENDAR_ACCOUNT_ID` and `GOOGLE_MAPS_API_KEY`.
**The calendar refresh token must include the `calendar.events` scope** to add
events (the Slot Finder alone only needs `calendar.readonly`).

| Variable | Default | |
| --- | --- | --- |
| `BOOKING_ENABLED` | `false` | kill switch |
| `BOOKING_AREA_TOKEN_SECRET` | none, required | signs the areaToken (any long random string) |
| `BOOKING_ALLOWED_ORIGINS` | we-fix-consoles.com, www | browser origins allowed |
| `BOOKING_ALLOWED_ORIGIN_SUFFIXES` | none | e.g. `.we-fix-consoles.pages.dev` for previews |
| `BOOKING_TURNSTILE_SECRET` | none (check skipped) | Cloudflare Turnstile secret |
| `BOOKING_MAPS_DAILY_CAP` | 500 | Routes elements a day |
| `BOOKING_DRIVE_FALLBACK` | `true` | `false`: answer `maps_budget` instead of estimating when Routes can't answer |
| `GOOGLE_PLACES_API_KEY` | none (free lookups) | key "Address lookup key (booking + app)": Places API (New) + Geocoding API only |
| `GOOGLE_GEO_DAILY_CAP` | 25000 | Backstop: Google address requests per server instance a day, then the free lookups. The real limits are the Google Cloud quotas: 15,000 suggestions, 3,000 Place Details and 3,000 geocodes a day |
| `BOOKING_DRIVE_ESTIMATE` | `false` | test copies only: drive times from straight-line distance, no Google (see `scripts/booking-test/README.md`) |
| `BOOKING_WINDOW_DAYS` | 7 | how far ahead customers can book |
| `BOOKING_MIN_LEAD_MINUTES` | 90 | |
| `BOOKING_MAX_DRIVE_MIN` | 45 | service area when the ZIP list is empty: drive from home base |
| `BOOKING_SITE_URL` | https://we-fix-consoles.com | cancel links for bookings that came from no allowed origin |
| `BOOKING_SERVICE_AREA_GEOJSON` | none | optional polygon (GeoJSON) |
| `BOOKING_HOLD_MINUTES` / `BOOKING_JOB_MINUTES` | 10 / 60 | |
| `BOOKING_MAX_ACTIVE_PER_PHONE` / `BOOKING_MAX_PER_ADDRESS_PER_DAY` | 2 / 1 | |
| `BOOKING_CALENDAR_ID` | `GOOGLE_CALENDAR_ID` or primary | where events go |
| `BOOKING_EMAIL_SUBJECT_PREFIX` | empty | e.g. `[BETA] ` |
| `BOOKING_EMAIL_FROM` | none | customer confirmation sender; customer email is only sent when set |
| `BOOKING_RATE_*` | 10/h check-area (30/h more for addresses not found), 150/h suggest, 30/h days+slots+release, 10/h hold, 3/day book, 30/h manage+cancel | per client address; a book attempt counts only with valid details and a live hold (replays and typos do not) |

Email: the owner's booking emails use `BOOKING_EMAIL_FROM` once it is set,
else `RESEND_FROM_EMAIL`. While that is Resend's sandbox sender
(`onboarding@resend.dev`), Resend only delivers to the email that owns the
Resend account. we-fix-consoles.com is verified in Resend (DNS records on
Cloudflare: `resend._domainkey`, and `send` / `rsend` for bounces). **Customers get no confirmation email, and so no cancel link, until
`BOOKING_EMAIL_FROM` is set** to a sender on that verified domain; the booking
page's "we'll email you a cancel link" hint only shows once it is. The
customer SMS copy is logged until sent.dm is wired (it has no cancel link yet).

## The test version

An App Engine version named `booking-beta`, deployed **without** traffic:
https://booking-beta-dot-kpital-os.uc.r.appspot.com. It runs this branch with
the production config plus the booking settings and a calendar token that has
`calendar.events`; that config is the Secret Manager secret
`backend-booking-beta-app-yaml`. It shares the production database (booking
uses only the four `booking*` collections) and the production push/email
settings. The website's preview (`npm run build:beta`,
https://booking-beta.we-fix-consoles.pages.dev) points at it.

Redeploy it from this branch:

```bash
gcloud secrets versions access latest --secret=backend-booking-beta-app-yaml --project=kpital-os > app.booking-beta.yaml
gcloud app deploy app.booking-beta.yaml --project=kpital-os --version=booking-beta --no-promote --quiet
rm app.booking-beta.yaml
```

Never drop `--no-promote`: without it the version takes all live traffic.

## Going live

1. Add the `BOOKING_*` variables to the production config (Secret Manager
   `backend-app-yaml`) and replace `GOOGLE_CALENDAR_REFRESH_TOKEN` with one that
   has `calendar.events` (the one in `backend-booking-beta-app-yaml` works; it
   also covers the Slot Finder's reads). Use real Turnstile keys. Set
   `BOOKING_EMAIL_FROM` once the domain is verified in Resend, so customers get
   their confirmation and cancel link. Done 2026-12-01: version 3 of
   `backend-app-yaml` (version 1 is the config before booking; version 3 also
   replaces the JWT, cron, Resend, Maps, calendar client and invite secrets), sender
   `We-Fix-Consoles <support@we-fix-consoles.com>` (Cloudflare Email Routing
   forwards replies to the owner), Turnstile widget "We-Fix-Consoles booking".
2. Merge this branch to main; CI deploys it. Right after, give the
   `kpital-os-mcp` worker the new `CRON_SECRET` (`npx wrangler secret put
   CRON_SECRET --name kpital-os-mcp`), before its 08:00 UTC run, and check
   https://api.kpitaltech.com/api/public/booking/status says enabled.
3. Build the website with `npm run build:prod` (production API and the real
   Turnstile site key), and deploy it. Book and cancel once on
   we-fix-consoles.com: only the live domain exercises the real Turnstile key.
4. Delete the `booking-beta` App Engine version.
5. Once it has run cleanly for a day, retire the replaced credentials (the
   Nov 19 version still uses them, so this ends rollback to it): the old Maps
   key "Slot Finder Routes key", the old Resend key "KpitalOS", and the
   calendar client's older secret.

Rollback: `gcloud app services set-traffic default --splits=20261119t064024=1`
for the backend; `npm run build` and deploy for a website without booking.
