// Public online-booking API for the We-Fix-Consoles website, mounted at
// /api/public/booking before the app's own CORS (it answers other origins).
//
//   GET  /status       on/off and which parts are live
//   POST /suggest      address suggestions as the customer types
//   POST /check-area   is the address in the service area? -> areaToken
//   GET  /area-map     the outline of the service area, for a map
//   GET  /days         the days with a window that fits this address
//   GET  /slots        a day's windows
//   POST /hold         hold a window for 10 minutes
//   POST /release      let go of the customer's own hold
//   POST /book         book a held window (Idempotency-Key header)
//   POST /manage       the booking a customer's email link is for
//   POST /cancel       the customer cancels it from that link
//   POST /change       the customer moves it to a time they held
//   GET  /text         the page behind the "Text …" buttons in the emails
//
// Errors answer { error: "<code>" } with the codes the booking page knows.
// Only the website origins may call it from a browser; Turnstile guards
// /check-area and /book; everything is rate limited per client address.
//
// The handlers live in ./handlers, the shared request plumbing in ./http.
import express, { Router } from "express";
import { checkArea, suggest } from "./handlers/address.js";
import { areaMap } from "./handlers/areaMap.js";
import { book } from "./handlers/book.js";
import { change } from "./handlers/change.js";
import { cancel, manage } from "./handlers/manage.js";
import { days, hold, release, slots } from "./handlers/slots.js";
import { status } from "./handlers/status.js";
import { textLink } from "./handlers/textLink.js";
import { bookingCors } from "./http/cors.js";
import { errorHandler, notFound, route } from "./http/errors.js";

export { sameStreetLine, toE164 } from "./text.js";

const router = Router();

router.use(bookingCors);
router.use(express.json({ limit: "16kb" }));

router.get("/status", route(status));
router.post("/suggest", route(suggest));
router.post("/check-area", route(checkArea));
router.get("/area-map", route(areaMap));
router.get("/days", route(days));
router.get("/slots", route(slots));
router.post("/hold", route(hold));
router.post("/release", route(release));
router.post("/book", route(book));
router.post("/manage", route(manage));
router.post("/cancel", route(cancel));
router.post("/change", route(change));
router.get("/text", route(textLink));

router.use(notFound);
router.use(errorHandler);

export default router;
