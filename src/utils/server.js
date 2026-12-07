import mongoose from "mongoose";

// req.accountId is a string (it comes out of the JWT). find()/updateOne() cast
// it against the schema automatically, but aggregate() does NOT — a raw string
// in a $match silently matches nothing. Always wrap it for aggregation stages.
export function toAccountObjectId(accountId) {
  if (!accountId) throw new Error("An accountId is required.");
  return accountId instanceof mongoose.Types.ObjectId
    ? accountId
    : new mongoose.Types.ObjectId(String(accountId));
}

export function asyncHandler(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export async function withTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}
