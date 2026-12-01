# Booking test run

An end-to-end test of online booking with real addresses, run against a
**test copy** of the backend (never the live site or the beta: it books
dozens of visits). Every case knows the answer it should get, and the run
scores how many got it:

1. **Address checks**: one real address in every ZIP code of
   `src/booking/service-zips.json` (in and out), plus other ways of typing
   (lowercase, ZIP+4, apartment numbers), other cities and states, made-up
   addresses and typos (typos are reported, not scored).
2. **Booking rules**: bookings that should be confirmed and refusals that
   should happen: bad details, the phone and address caps, a held time,
   repeated submits, the cancel link.
3. **Rush**: 100 customers try to book the same day at the same moment. Pass
   means no server errors, no time booked twice, one calendar event per
   booking, and a clear answer for every customer.

`addresses.json` comes from `find-addresses.mjs` (Census TIGER address-range
files for the area's counties, each address confirmed with the Census
geocoder). Re-run it when the ZIP list changes.

## The test copy

An App Engine version `booking-test`, deployed with `--no-promote` (no
traffic). Its config is the beta's with:

- `MONGODB_URI` naming a separate database (`kpital-booking-test`): no real
  bookings, customers or push subscriptions, so nobody gets notified;
- `GOOGLE_CALENDAR_ID` and `BOOKING_CALENDAR_ID` = an empty "Booking tests"
  calendar on the owner's Google account;
- no `RESEND_*` or `VAPID_*` (no email, no push);
- a fresh `BOOKING_AREA_TOKEN_SECRET`;
- `BOOKING_DRIVE_ESTIMATE=true` (drive times from straight-line distance:
  free, the same every run);
- every `BOOKING_RATE_*` raised (the run comes from one address).

## Steps

The "Booking tests" calendar already exists on the owner's Google account
(Calendar ID `7a183e0479cebf15c07732e4a9d426a1963884eb2153679899bd17dc5b4b8560@group.calendar.google.com`).
Run from the backend folder; never commit `test.yaml` or `beta.yaml`.

```bash
gcloud secrets versions access latest --secret=backend-booking-beta-app-yaml --project=kpital-os > beta.yaml
node scripts/booking-test/make-test-config.mjs beta.yaml test.yaml 7a183e0479cebf15c07732e4a9d426a1963884eb2153679899bd17dc5b4b8560@group.calendar.google.com
rm beta.yaml

node scripts/booking-test/with-env.mjs test.yaml scripts/booking-test/setup-test-db.mjs
cp test.yaml app.booking-test.yaml
gcloud app deploy app.booking-test.yaml --project=kpital-os --version=booking-test --no-promote --quiet
rm app.booking-test.yaml

node scripts/booking-test/with-env.mjs test.yaml scripts/booking-test/run.mjs \
  --api https://booking-test-dot-kpital-os.uc.r.appspot.com/api/public/booking \
  --addresses scripts/booking-test/addresses.json --out results.json

# afterwards: cancel the test bookings (empties the test calendar), delete the
# test database and the test copy, and the config with its secrets
node scripts/booking-test/with-env.mjs test.yaml scripts/booking-test/cleanup.mjs
gcloud app versions delete booking-test --service=default --project=kpital-os --quiet
rm test.yaml
```

To run it again on the same test copy, run `setup-test-db.mjs` after
`cleanup.mjs` (it rebuilds the booking indexes, including the unique one that
makes double booking impossible). The run takes a minute or two; `--only area`
runs the address checks alone.

## Results so far

2026-11-30: 267 of 267 cases passed (247 address checks, 20 booking rules);
the rush (100 customers from 100 ZIP codes, one day) gave 7 confirmed
bookings, one per time, 93 clear "no time left" answers, no errors, and every
back-to-back pair left enough drive time. Under that burst, on the live
config's 2 small instances, answers took about 7 seconds typically and up to
17 seconds.

2026-12-01: 5 AI agents used the booking page in a browser at the same time,
each as a different customer (laptop and phone, English and Spanish, lazy
typing, an out-of-area Friendswood address, one who changed her mind and then
cancelled from the email link). All 5 got the outcome they should, the
calendar and database agreed, and the cancel link removed its event.

## AI customers through the page

To put the booking page itself in front of AI agents (or people), point a
local build at the test copy: add `http://localhost:4402` to
`BOOKING_ALLOWED_ORIGINS` in `test.yaml` before deploying, build the website
with `NEXT_PUBLIC_BOOKING_API=https://booking-test-dot-kpital-os.uc.r.appspot.com/api/public/booking`
(plus the `build:beta` Turnstile test key), and serve its `out/` folder on
port 4402. Customer email is off on the test copy, so for a cancel test sign
the link with `signCancelToken` and the test copy's
`BOOKING_AREA_TOKEN_SECRET` (expiry: the visit's end + 14 days).
