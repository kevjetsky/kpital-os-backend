import { assertSafeDatabase, confirmDatabaseTarget, databaseHost, isLocalDatabase } from "../dbTarget.js";

describe("database target", () => {
  it("reads the host without credentials", () => {
    expect(databaseHost("mongodb+srv://user:pass@cluster0.abc.mongodb.net/db?retryWrites=true")).toBe("cluster0.abc.mongodb.net");
    expect(databaseHost("mongodb://127.0.0.1:27017/kpital-dev")).toBe("127.0.0.1");
    expect(databaseHost("mongodb://a.example:27017,b.example:27017/x?replicaSet=rs")).toBe("a.example");
    expect(databaseHost("not a uri")).toBe("");
  });

  it("knows a database on this machine", () => {
    expect(isLocalDatabase("mongodb://localhost:27017/x")).toBe(true);
    expect(isLocalDatabase("mongodb://127.0.0.1:55555/")).toBe(true);
    expect(isLocalDatabase("mongodb+srv://u:p@cluster0.abc.mongodb.net/")).toBe(false);
  });

  it("keeps a local run off a remote database unless asked", () => {
    const remote = "mongodb+srv://u:p@cluster0.abc.mongodb.net/";
    expect(() => assertSafeDatabase(remote, { NODE_ENV: "development" })).toThrow(/cluster0\.abc\.mongodb\.net/);
    expect(() => assertSafeDatabase(remote, { NODE_ENV: "development", ALLOW_REMOTE_DB: "true" })).not.toThrow();
    expect(() => assertSafeDatabase(remote, { NODE_ENV: "production" })).not.toThrow();
    expect(() => assertSafeDatabase("mongodb://127.0.0.1:27017/x", {})).not.toThrow();
  });

  it("makes scripts name a remote host back", () => {
    const remote = "mongodb+srv://u:p@cluster0.abc.mongodb.net/";
    expect(() => confirmDatabaseTarget(remote, {})).toThrow(/CONFIRM_DB_HOST=cluster0\.abc\.mongodb\.net/);
    expect(() => confirmDatabaseTarget(remote, { CONFIRM_DB_HOST: "other.mongodb.net" })).toThrow();
    expect(confirmDatabaseTarget(remote, { CONFIRM_DB_HOST: "cluster0.abc.mongodb.net" })).toBe("cluster0.abc.mongodb.net");
    expect(confirmDatabaseTarget("mongodb://127.0.0.1:1/x", {})).toBe("127.0.0.1");
  });
});
