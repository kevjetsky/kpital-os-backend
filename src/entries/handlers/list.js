import { Entry } from "../../models/Entry.js";
import { asyncHandler, parsePaginationValue } from "../../utils.js";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "../../constants.js";
import { buildListQuery } from "../listQuery.js";
import { attachRefundLinks } from "../refundLinks.js";

const NEWEST_FIRST = { date: -1, createdAt: -1 };

// One page of records with the totals the pager needs.
async function findPage(query, page, limit) {
  const [total, entries] = await Promise.all([
    Entry.countDocuments(query),
    Entry.find(query).sort(NEWEST_FIRST).skip((page - 1) * limit).limit(limit).lean()
  ]);
  return { entries, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
}

// GET /api/entries (and POST /api/entries/query with the same values in the
// body). Without page or limit it sends every matching record as a plain list.
export const list = asyncHandler(async (req, res) => {
  const { query, error } = buildListQuery(req.accountId, req.query);
  if (error) return res.status(400).json({ message: error });

  const { page, limit } = req.query;
  if (page === undefined && limit === undefined) {
    const entries = await Entry.find(query).sort(NEWEST_FIRST).lean();
    return res.json(await attachRefundLinks(req.accountId, entries));
  }

  const parsedPage = parsePaginationValue(page, 1);
  const parsedLimit = parsePaginationValue(limit, DEFAULT_PAGE_SIZE);
  if (!parsedPage || !parsedLimit) {
    return res.status(400).json({ message: "Pagination values must be positive integers." });
  }

  const { entries, pagination } = await findPage(query, parsedPage, Math.min(parsedLimit, MAX_PAGE_SIZE));
  return res.json({ items: await attachRefundLinks(req.accountId, entries), pagination });
});
