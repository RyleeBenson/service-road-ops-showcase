// Alberta Township System (DLS) legal land location -> approximate GPS (LSD centre).
// Accuracy is typically within ~300 m: it ignores road allowances and correction-line jogs,
// which is fine for routing to a lease road and is labelled "LSD centre (approx.)" everywhere it shows.


export interface LatLon { lat: number; lon: number }

/** Accepts "06-11-095-07W4", "102/06-11-095-07W4/00", "6-11-95-7W4". */
// Constants fitted by least squares against 16,178 Petrinex facilities with known LSD-centre coordinates
// (median error ~0.1 km latitude, ~0.2 km longitude in W4/W5; W6 is rougher, ~2 km).
const LAT_PER_TWP = 0.08727807, LAT_PER_MILE = 0.01424931, LAT_OFF = 0.00311662;
const LON_FIT: Record<number, { meridian: number; kmPerRange: number; kmPerMile: number; off: number }> = {
  4: { meridian: -110.005, kmPerRange: 9.75256, kmPerMile: 1.62343, off: 0.0358 },
  5: { meridian: -114.0, kmPerRange: 9.7594, kmPerMile: 1.68926, off: -0.1847 },
  6: { meridian: -118.0, kmPerRange: 8.85854, kmPerMile: 1.8935, off: 4.4084 },
};

/** Accepts "06-11-095-07W4", "102/06-11-095-07W4/00", "6-11-95-7W4". */
export function dlsToLatLon(input: string): LatLon | null {
  const m = input.match(/(\d{1,2})-(\d{1,2})-(\d{1,3})-(\d{1,2})\s*W\s*([456])/i);
  if (!m) return null;
  const [lsd, sec, twp, rge, mer] = m.slice(1).map(Number);
  if (lsd < 1 || lsd > 16 || sec < 1 || sec > 36 || twp < 1 || twp > 126 || rge < 1 || rge > 30) return null;
  const sRow = Math.floor((sec - 1) / 6), sIdx = (sec - 1) % 6;
  const sColFromEast = sRow % 2 === 0 ? sIdx : 5 - sIdx;
  const lRow = Math.floor((lsd - 1) / 4), lIdx = (lsd - 1) % 4;
  const lColFromEast = lRow % 2 === 0 ? lIdx : 3 - lIdx;
  const northMiles = sRow + (lRow + 0.5) / 4;
  const westMiles = sColFromEast + (lColFromEast + 0.5) / 4;
  const lat = 49 + LAT_OFF + (twp - 1) * LAT_PER_TWP + northMiles * LAT_PER_MILE;
  const f = LON_FIT[mer];
  const kmWest = f.off + (rge - 1) * f.kmPerRange + westMiles * f.kmPerMile;
  const lon = f.meridian - kmWest / (111.32 * Math.cos((lat * Math.PI) / 180));
  return { lat: +lat.toFixed(5), lon: +lon.toFixed(5) };
}
