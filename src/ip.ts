// IPv6 address helpers shared by the security group and DNS write commands.

/** The 16 bytes of a valid IPv6 address (with an optional dotted IPv4 tail). */
export function ipv6Bytes(address: string): number[] {
    let text = address.toLowerCase();
    const tail = text.slice(text.lastIndexOf(":") + 1);
    if (tail.includes(".")) {
        const [a = 0, b = 0, c = 0, d = 0] = tail.split(".").map(Number);
        text = `${text.slice(0, text.length - tail.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
    }
    const [head = "", rest] = text.split("::");
    const left = head === "" ? [] : head.split(":");
    const right = rest === undefined || rest === "" ? [] : rest.split(":");
    const groups =
        rest === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
    return groups.flatMap((group) => {
        const value = parseInt(group, 16);
        return [value >> 8, value & 0xff];
    });
}

/** The RFC 5952 text of 16 IPv6 bytes: lower case, no leading zeros, the longest zero run as `::`. */
export function ipv6Text(bytes: readonly number[]): string {
    const groups = Array.from({ length: 8 }, (_, i) => ((bytes[2 * i] ?? 0) << 8) | (bytes[2 * i + 1] ?? 0));
    let bestStart = -1;
    let bestLength = 0;
    for (let i = 0; i < 8; i++) {
        let length = 0;
        while (i + length < 8 && groups[i + length] === 0) length++;
        if (length > bestLength && length >= 2) {
            bestStart = i;
            bestLength = length;
        }
    }
    const hex = groups.map((group) => group.toString(16));
    if (bestStart === -1) return hex.join(":");
    return `${hex.slice(0, bestStart).join(":")}::${hex.slice(bestStart + bestLength).join(":")}`;
}
