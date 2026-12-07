# Backend architecture

Express API on MongoDB (Mongoose), deployed to App Engine. This page says where code goes so files stay small as the API grows.

## The rule: small files, grouped by feature

- **400 lines is the hard limit** for any source file (tests are not counted). `npm test` runs `npm run check:size` first and fails above it.
- **Above 300 lines is a warning**: split the file the next time you touch it.
- One endpoint handler, or one closely related group of handlers, per file.
- Business rules are plain functions with no `req`/`res`, so they can be tested without HTTP.

## How a request flows

```
src/routes/<area>.js            URL + middleware (auth, validation, rate limits) → handler
src/controllers/<area>Controller.js   thin barrel: re-exports the handlers below
src/<feature>/handlers/*.js     reads req, calls the feature's rules, writes res
src/<feature>/*.js              the business rules (pure where possible)
src/models/*.js                 Mongoose schemas
src/services/*.js               outside services (email, storage, calendar, maps)
```

Routes import from the controller, so moving a handler between files never changes a route.

## Where things live

| Folder | What goes there |
| --- | --- |
| `src/entries/` | Records (jobs, sales, expenses, refunds, payments). `handlers/` holds one file per endpoint group. `input/` turns a request body into a record, one concern per file (customer, line items, money, tax rate, refund, status...), joined by `input/resolveEntryInput.js`. |
| `src/referenceOptions/` | Customers, businesses and products/services: field rules per kind, and the handlers. |
| `src/booking/` | The public booking site. `handlers/` holds the endpoints, `http/` the request plumbing (CORS, guards, errors), `notify/` the emails, SMS and calendar files. |
| `src/stickDrift/` | We Fix Stick Drift mail-in orders. `workOrders/` holds the owner, website and label endpoints, `statusMachine.js` the allowed status moves, `postage/` the Shippo calls behind `postage.js`, and `addressSuggestions.js` the return-address suggestions (free Census and Photon lookups, nationwide). |
| `src/auth/`, `src/inventory/`, `src/recurring/` | Sign-in, inventory and recurring templates. Each has `handlers/` (one endpoint group per file) plus its shared rules (`verificationCode.js`, `schedule.js`). |
| `src/slotFinder/`, `src/insights/` | Slot search (`findSlots.js` for one day, `searchDays.js` for several, `dayBookings.js` and `slotMath.js` for the helpers) and route/area insights. |
| `src/utils/` | Shared helpers, one topic per file (money, dates, auth, accounts, contacts, values). `src/utils.js` re-exports them all, so `import { … } from "../utils.js"` keeps working. |
| `src/middleware/` | Express middleware. |
| `src/models/` | One Mongoose model per file. `tenantGuard.js` stops a query that forgot its `accountId` from reaching other accounts' data. |
| `src/services/` | One outside service per file (email, storage, calendar, maps, push). |

## Adding an endpoint

1. Put the rule in the feature folder (`src/<feature>/<rule>.js`) and unit-test it.
2. Add the handler in `src/<feature>/handlers/`, keeping it to request in, response out.
3. Re-export it from the area's controller and wire the route in `src/routes/<area>.js`.
4. Add a route test under `src/__tests__/`.

## Splitting a file that is getting big

Move the pure helpers out first, then group the handlers by what they serve. Keep the old file as a barrel that re-exports the same names, so no importer has to change. Don't change response shapes, status codes or error messages in the same commit as a move.

## Checks

```bash
npm test
```
