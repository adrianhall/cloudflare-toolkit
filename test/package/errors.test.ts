import { describe, expect, it } from "vitest";
import * as errors from "@adrianhall/cloudflare-toolkit/errors";
import { ProblemDetailsError } from "@adrianhall/cloudflare-toolkit/problem-details";

const GENERATORS: [name: string, status: number][] = [
  ["badRequest", 400],
  ["unauthorized", 401],
  ["forbidden", 403],
  ["notFound", 404],
  ["methodNotAllowed", 405],
  ["gone", 410],
  ["contentTooLarge", 413],
  ["unsupportedMediaType", 415],
  ["unprocessableContent", 422],
  ["preconditionFailed", 412],
  ["preconditionRequired", 428],
  ["internalServerError", 500],
  ["notImplemented", 501],
  ["serviceUnavailable", 503]
];

describe("dist errors/index.js — exports", () => {
  it.each(GENERATORS)("exports %s as a function", (name) => {
    expect(typeof errors[name as keyof typeof errors]).toBe("function");
  });

  it("exports exactly the documented runtime symbols", () => {
    expect(Object.keys(errors).sort()).toStrictEqual(GENERATORS.map(([name]) => name).sort());
  });
});

describe("error generators smoke test against the built dist/", () => {
  it.each(GENERATORS)("%s produces the %i-status ProblemDetailsError", (name, status) => {
    const generator = errors[name as keyof typeof errors] as (input?: {
      detail?: string;
    }) => ProblemDetailsError;
    const error = generator({ detail: "boom" });
    expect(error).toBeInstanceOf(ProblemDetailsError);
    expect(error.problemDetails.status).toBe(status);
    expect(error.problemDetails.detail).toBe("boom");
  });
});
