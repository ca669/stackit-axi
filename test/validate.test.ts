import { describe, expect, it } from "vitest";
import { isRegion, isUuid } from "../src/validate.js";

describe("validate", () => {
    it.each([
        ["11111111-1111-4111-8111-111111111111", true],
        ["AAAAAAAA-0000-4000-8000-000000000001", true],
        ["11111111-1111-4111-8111-11111111111", false],
        ["not-a-uuid", false],
        ["", false],
    ])("isUuid(%j) is %s", (value, expected) => {
        expect(isUuid(value)).toBe(expected);
    });

    it.each([
        ["eu01", true],
        ["eu02", true],
        ["EU01", false],
        ["eu1", false],
        ["eu01-1", false],
        ["", false],
    ])("isRegion(%j) is %s", (value, expected) => {
        expect(isRegion(value)).toBe(expected);
    });
});
