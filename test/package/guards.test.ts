import { describe, expect, it } from "vitest";
import * as guards from "@adrianhall/cloudflare-toolkit/guards";

describe("dist guards/index.js — exports", () => {
  it("exports sqlCount as a function", () => {
    expect(typeof guards.sqlCount).toBe("function");
  });

  it("exports throwIfNull as a function", () => {
    expect(typeof guards.throwIfNull).toBe("function");
  });

  it("exports valueOrDefault as a function", () => {
    expect(typeof guards.valueOrDefault).toBe("function");
  });

  it("exports InvalidShapeError and NullError as classes", () => {
    expect(typeof guards.InvalidShapeError).toBe("function");
    expect(typeof guards.NullError).toBe("function");
  });

  it("exports exactly the documented runtime symbols", () => {
    expect(Object.keys(guards).sort()).toStrictEqual(
      ["InvalidShapeError", "NullError", "sqlCount", "throwIfNull", "valueOrDefault"].sort()
    );
  });
});

describe("guards smoke test against the built dist/", () => {
  it("valueOrDefault falls back to the default for null/undefined", () => {
    expect(guards.valueOrDefault(null, "fallback")).toBe("fallback");
    expect(guards.valueOrDefault("value", "fallback")).toBe("value");
  });

  it("throwIfNull throws NullError (plain Error subclass) for null/undefined and narrows for defined values", () => {
    expect(() => guards.throwIfNull(null, "boom")).toThrow(guards.NullError);
    expect(() => guards.throwIfNull(undefined, "boom")).toThrow(guards.NullError);
    expect(() => guards.throwIfNull("value", "boom")).not.toThrow();

    const error = new guards.NullError("boom");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("NullError");
    expect(error.message).toBe("boom");
  });

  it("sqlCount reads the count property off a D1-shaped row and throws InvalidShapeError on bad shape", () => {
    expect(guards.sqlCount({ count: 5 })).toBe(5);
    expect(() => guards.sqlCount({ count: "5" })).toThrow(guards.InvalidShapeError);

    const error = new guards.InvalidShapeError("bad shape");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("InvalidShapeError");
    expect(error.message).toBe("bad shape");
  });
});
