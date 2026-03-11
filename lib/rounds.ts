//app/lib/rounds.ts

// Handles number | string | bigint | hex | "123n" | "1_234"
// …and common Move/RPC wrappers: {U64:"123"}, {u64:"123"}, {value:…}, {inner:…}, {vec:[…]}
export const toIndex = (v: any): number | null => {
  const toInt = (x: any): number | null => {
    if (x == null) return null;
    if (typeof x === "number") return Number.isFinite(x) ? Math.trunc(x) : null;
    if (typeof x === "bigint") {
      const n = Number(x);
      return Number.isSafeInteger(n) ? n : null;
    }
    if (typeof x === "string") {
      const s = x.trim();
      // fast path: plain/hex/underscored/with trailing 'n'
      const cleaned = s.replace(/[,_]/g, "").replace(/n$/i, "");
      let n: number;
      if (/^0x[0-9a-f]+$/i.test(cleaned)) n = parseInt(cleaned, 16);
      else if (/^\d+$/.test(cleaned)) n = Number(cleaned);
      else {
        // last resort: pull first integer run from strings like "market#123" / "round-42"
        const m = cleaned.match(/(\d{1,})/);
        n = m ? Number(m[1]) : NaN;
      }
      return Number.isFinite(n) ? n : null;
    }
    if (Array.isArray(v)) {
      // take first element that parses
      for (const item of v) {
        const n = toInt(item);
        if (n != null) return n;
      }
      return null;
    }
    if (typeof v === "object") {
      // common Move JSON encodings
      if ("U64" in v) return toInt((v as any).U64);
      if ("u64" in v) return toInt((v as any).u64);
      if ("value" in v) return toInt((v as any).value);
      if ("inner" in v) return toInt((v as any).inner);
      if ("vec" in v && Array.isArray((v as any).vec)) return toInt((v as any).vec);
      if ("Vector" in v && Array.isArray((v as any).Vector)) return toInt((v as any).Vector);
      if ("Struct" in v && (v as any).Struct?.fields) {
        // look for a plausible u64-looking field
        for (const f of (v as any).Struct.fields as any[]) {
          if (typeof f?.name === "string" && /index|idx|id|market/i.test(f.name)) {
            const n = toInt(f.value);
            if (n != null) return n;
          }
        }
      }
    }
    return null;
  };
  const n = toInt(v);
  return n != null && n >= 0 ? n : null;
};

// Robust index extractor across history/event variants.
// Prefers rolled target when present (so your "History" shows the destination round).
export const getRoundIndexFromHistory = (row: any): number | null => {
  // status tags you use: 1=BET, 2=ROLLED_FROM, 3=ROLLED_TO, 4=CLAIMED
  const status =
    toIndex(row?.status_tag) ??
    toIndex(row?.statusTag) ??
    toIndex(row?.status) ?? null;

  // If it's a roll, prefer the target round ("rolled_to"/aliases)
  const rolledTargetCandidates = [
    row?.rolled_to, row?.rolledTo, row?.roll_to, row?.rollTo,
    row?.rolled?.to, row?.roll?.to,
    row?.data?.rolled_to, row?.data?.rolledTo,
  ];
  if (status === 3 /*ROLLED_TO*/ || status === 2 /*ROLLED_FROM*/) {
    for (const c of rolledTargetCandidates) {
      const k = toIndex(c);
      if (k != null) return k;
    }
  }

  // Common flat fields
  const flatCandidates = [
    row?.market_index, row?.marketIndex,
    row?.index, row?.roundIndex, row?.round_index, row?.round,
    row?.i, row?.idx, row?.k,
    row?.id, row?.market_id, row?.marketId,
  ];

  for (const c of flatCandidates) {
    const k = toIndex(c);
    if (k != null) return k;
  }

  // Nested shapes (API/event wrappers)
  const nestedCandidates = [
    row?.market?.index, row?.market?.i, row?.market?.idx,
    row?.data?.market_index, row?.data?.index,
    row?.args?.market_index, row?.args?.index,
    row?.event?.market_index, row?.event?.index,
    row?.payload?.market_index, row?.payload?.index,
  ];
  for (const c of nestedCandidates) {
    const k = toIndex(c);
    if (k != null) return k;
  }

  // As a final rescue, try reading digits from a string id like "market#123"
  if (typeof row?.id === "string") {
    const k = toIndex(row.id);
    if (k != null) return k;
  }

  return null;
};

// Normalize winner/outcome fields to 'up' | 'down' | 'tie' | null
export const normalizeWinner = (j: any): "up" | "down" | "tie" | null => {
  const raw =
    j?.winning_side ?? j?.winner ?? j?.outcome ?? j?.result ?? j?.state ?? j?.status;
  if (!raw) return null;

  const s = String(raw).trim().toLowerCase();
  if (s === "up" || s === "down" || s === "tie") return s;

  // Handle things like "WIN_UP", "UPPER", enums, etc.
  if (/(^|[_\s-])up($|[_\s-])/.test(s)) return "up";
  if (/(^|[_\s-])down($|[_\s-])/.test(s)) return "down";
  if (/tie|draw|rolled/.test(s)) return "tie";

  return null;
};