import { app, HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";

// Allowlist: only species we've chosen to support (verify codes via eBird's taxonomy endpoint)
const SPECIES: Record<string, string> = {
  rinkin1: "Ringed Kingfisher",
  grnkin: "Green Kingfisher",
  belkin1: "Belted Kingfisher",
};

interface EbirdObservation {
  speciesCode: string;
  comName: string;
  locName: string;
  obsDt: string;
  howMany?: number;
  lat: number;
  lng: number;
  locationPrivate: boolean;
  subId: string;
}

interface Sighting {
  comName: string;
  locName: string;
  obsDt: string;
  howMany: number | null;
  lat: number;
  lng: number;
  subId: string;
}

// In-memory cache: survives warm invocations, resets on cold start. Good enough for now.
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const cache = new Map<string, { fetchedAt: number; data: Sighting[] }>();

async function sightings(req: HttpRequest, ctx: InvocationContext): Promise<HttpResponseInit> {
  const species = req.query.get("species") ?? "rinkin1";
  const region = req.query.get("region") ?? "US-TX";
  const back = Math.min(Number(req.query.get("back") ?? 14), 30);

  if (!(species in SPECIES)) {
    return { status: 400, jsonBody: { error: "Unsupported species", allowed: Object.keys(SPECIES) } };
  }
  if (!/^[A-Z]{2}(-[A-Z0-9]{2,3})?$/.test(region)) {
    return { status: 400, jsonBody: { error: "Invalid region code" } };
  }

  const key = `${species}|${region}|${back}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) {
    return { jsonBody: { cached: true, species: SPECIES[species], sightings: hit.data } };
  }

  const apiKey = process.env.EBIRD_API_KEY;
  if (!apiKey) {
    ctx.error("EBIRD_API_KEY is not set");
    return { status: 500, jsonBody: { error: "Server misconfigured" } };
  }

  const url = `https://api.ebird.org/v2/data/obs/${region}/recent/${species}?back=${back}`;
  const upstream = await fetch(url, { headers: { "X-eBirdApiToken": apiKey } });

  if (!upstream.ok) {
    ctx.error(`eBird returned ${upstream.status}`);
    return { status: 502, jsonBody: { error: "Upstream eBird error" } };
  }

  const raw = (await upstream.json()) as EbirdObservation[];
  const data: Sighting[] = raw
    .filter(o => !o.locationPrivate && !/restricted|private/i.test(o.locName))
    .map(o => ({
      comName: o.comName,
      locName: o.locName,
      obsDt: o.obsDt,
      howMany: o.howMany ?? null,
      lat: o.lat,
      lng: o.lng,
      subId: o.subId,
    }));

  cache.set(key, { fetchedAt: Date.now(), data });
  return { jsonBody: { cached: false, species: SPECIES[species], sightings: data } };
}

app.http("sightings", {
  methods: ["GET"],
  authLevel: "anonymous",
  handler: sightings,
});