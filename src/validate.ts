const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REGION = /^[a-z]{2}\d{2}$/;

export function isUuid(value: string): boolean {
    return UUID.test(value);
}

export function isRegion(value: string): boolean {
    return REGION.test(value);
}
