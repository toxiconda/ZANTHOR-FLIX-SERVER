
/* ==========================================
   ZANTHOR FLIX ULTRA 4.4.0
   TMDB + INTERNET ARCHIVE
   SERIES + EPISODES
   HIGHLIGHTLY NBA + FOOTBALL
   STREAMING AVAILABILITY
   ANIMEDOC ANIME + STREAM PROXY
   PEERTUBE
   NODE.JS + EXPRESS + RENDER
========================================== */

import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { Readable } from "node:stream";
import { randomBytes } from "node:crypto";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.set("trust proxy", 1);
app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "1mb" }));

const TMDB_URL = "https://api.themoviedb.org/3";
const ARCHIVE_URL = "https://archive.org";
const SPORTS_URL = "https://sports.highlightly.net";
const ANIMEDOC_URL = "https://api.animedoc.cloud/api/v2/anime";
const PEERTUBE_URL = "https://peertube.cpy.re";
const HIGHLIGHTLY_KEY = process.env.HIGHLIGHTLY_API_KEY || "";

const SPORTS_CACHE_TIME = 60000;
const sportsCache = new Map();

// ==========================================
// OUTILS
// ==========================================

async function fetchJSON(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "User-Agent": "ZANTHOR-FLIX-ULTRA/4.3",
      ...(options.headers || {})
    },
    signal: options.signal || AbortSignal.timeout(60000)
  });

  if (!response.ok) {
    throw new Error(`Erreur distante : ${response.status}`);
  }

  return response.json();
}

function getPage(value) {
  let page = parseInt(value || "1", 10);
  if (isNaN(page) || page < 1) page = 1;
  if (page > 500) page = 500;
  return page;
}

function normalizeTitle(value = "") {
  return String(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function getHaitiDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Port-au-Prince",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
}

function escapeLucenePhrase(value = "") {
  return String(value)
    .trim()
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

// ==========================================
// PEERTUBE - OUTILS CORRIGES
// ==========================================

function normalizePeerTubeVideo(video) {
  const files = [
    ...(Array.isArray(video.files) ? video.files : []),
    ...(Array.isArray(video.streamingPlaylists)
      ? video.streamingPlaylists.flatMap(playlist =>
          Array.isArray(playlist.files) ? playlist.files : []
        )
      : [])
  ];

  const uniqueFiles = new Map();

  for (const file of files) {
    const url = file.fileUrl || file.fileDownloadUrl;

    if (!url || !/^https:\/\//i.test(url)) continue;

    uniqueFiles.set(url, {
      resolution: file.resolution?.label || "",
      height: file.resolution?.id || null,
      size: file.size || null,
      fileUrl: url
    });
  }

  const resolutions = [...uniqueFiles.values()]
    .sort((a, b) => (b.height || 0) - (a.height || 0));

  const thumbnailPath =
    video.thumbnailPath ||
    video.thumbnail ||
    null;

  const embedPath =
    video.embedPath ||
    (video.shortUUID
      ? `/videos/embed/${video.shortUUID}`
      : null);

  const watchUrl =
    video.url ||
    (video.shortUUID
      ? `${PEERTUBE_URL}/w/${video.shortUUID}`
      : null);

  return {
    id: video.id || null,
    uuid: video.uuid || "",
    shortUUID: video.shortUUID || "",
    title: video.name || video.title || "",
    description: video.description || "",
    duration: video.duration || 0,
    category: video.category?.label || "",
    language: video.language?.label || "",
    licence: video.licence?.label || "",
    licenceId: video.licence?.id || null,
    privacy: video.privacy?.label || "",
    privacyId: video.privacy?.id ?? null,

    thumbnail: thumbnailPath
      ? new URL(thumbnailPath, PEERTUBE_URL).toString()
      : null,

    embedUrl: embedPath
      ? new URL(embedPath, PEERTUBE_URL).toString()
      : null,

    watchUrl,
    views: video.views || 0,
    likes: video.likes || 0,
    hasAudio: video.hasAudio === true,
    hasVideo: video.hasVideo === true,
    downloadEnabled: video.downloadEnabled === true,
    resolutions,
    videoUrl: resolutions[0]?.fileUrl || null,

    playable:
      resolutions.length > 0 ||
      Boolean(embedPath),

    source: "PeerTube",
    instance: PEERTUBE_URL
  };
}

async function peerTubeFetch(path) {
  return fetchJSON(`${PEERTUBE_URL}${path}`, {
    headers: {
      Accept: "application/json"
    }
  });
}

// ==========================================
// TMDB
// ==========================================

async function tmdb(endpoint) {
  if (!process.env.TMDB_TOKEN) {
    throw new Error("TMDB_TOKEN manquant sur Render.");
  }

  return fetchJSON(`${TMDB_URL}${endpoint}`, {
    headers: {
      Authorization: `Bearer ${process.env.TMDB_TOKEN}`,
      accept: "application/json"
    }
  });
}

// ==========================================
// INTERNET ARCHIVE - LICENCES
// ==========================================

function isReusableLicense(license = "") {
  const value = String(license).toLowerCase();

  return (
    value.includes("publicdomain") ||
    value.includes("creativecommons.org/publicdomain/zero/") ||
    /creativecommons\.org\/licenses\/by(-sa)?\/(2\.0|3\.0|4\.0)/i.test(value)
  );
}

function getVideoFile(files = []) {
  return files.find(file => {
    if (!file.name) return false;

    const name = file.name.toLowerCase();
    const format = String(file.format || "").toLowerCase();

    const isMP4 =
      name.endsWith(".mp4") ||
      format.includes("mpeg4") ||
      format.includes("h.264");

    const isPrivate =
      file.private === "true" ||
      file.private === true;

    return isMP4 && !isPrivate;
  });
}

function getMetadata(data) {
  return data.metadata || {};
}

function archiveFileURL(identifier, filename, data = {}) {
  const archiveHost = data.d1 || data.server;
  const archiveDirectory = data.dir;

  const encodedFilename = filename
    .split("/")
    .map(encodeURIComponent)
    .join("/");

  if (archiveHost && archiveDirectory) {
    return `https://${archiveHost}${archiveDirectory}/${encodedFilename}`;
  }

  return `${ARCHIVE_URL}/download/${encodeURIComponent(identifier)}/${encodedFilename}`;
}

// ==========================================
// INTERNET ARCHIVE - ITEM
// ==========================================

async function getArchiveItem(identifier) {
  if (!/^[a-zA-Z0-9._-]{1,150}$/.test(identifier)) {
    return null;
  }

  let data;

  try {
    data = await fetchJSON(
      `${ARCHIVE_URL}/metadata/${encodeURIComponent(identifier)}`
    );
  } catch (error) {
    if (identifier !== "TheGeneral") return null;

    return {
      id: "TheGeneral",
      title: "The General",
      year: "1927",
      description: "",
      license: "http://creativecommons.org/licenses/publicdomain/",
      duration: "4039.15",
      videoUrl:
        "https://dn800308.us.archive.org/0/items/TheGeneral/The_General_512kb.mp4",
      downloadUrl:
        "https://dn800308.us.archive.org/0/items/TheGeneral/The_General_512kb.mp4",
      sourcePage: "https://archive.org/details/TheGeneral"
    };
  }

  const metadata = getMetadata(data);
  const license = metadata.licenseurl || "";

  if (!isReusableLicense(license)) return null;

  const video = getVideoFile(data.files || []);
  if (!video) return null;

  const videoUrl = archiveFileURL(identifier, video.name, data);

  return {
    id: identifier,
    title: metadata.title || identifier,
    year: metadata.year || "",
    description: Array.isArray(metadata.description)
      ? metadata.description.join(" ")
      : String(metadata.description || ""),
    creator: metadata.creator || "",
    license,
    duration: video.length || "",
    videoUrl,
    downloadUrl: videoUrl,
    sourcePage:
      `https://archive.org/details/${encodeURIComponent(identifier)}`
  };
}

// ==========================================
// INTERNET ARCHIVE - RECHERCHE FILMS
// ==========================================

async function searchArchive(title, limit = 10) {
  const cleanTitle = String(title || "")
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleanTitle) return [];

  const query = `mediatype:movies AND title:("${cleanTitle}")`;
  const params = new URLSearchParams();

  params.set("q", query);
  params.append("fl[]", "identifier");
  params.append("fl[]", "title");
  params.append("fl[]", "year");
  params.append("fl[]", "mediatype");
  params.set("rows", String(limit));
  params.set("page", "1");
  params.set("output", "json");

  const data = await fetchJSON(
    `${ARCHIVE_URL}/advancedsearch.php?${params.toString()}`
  );

  return data.response?.docs || [];
}

// ==========================================
// INTERNET ARCHIVE - RECHERCHE VIDEO
// ==========================================

async function searchArchiveVideos(term, limit = 20) {
  const phrase = escapeLucenePhrase(term);
  if (!phrase) return [];

  const query =
    `mediatype:movies AND (` +
    `title:"${phrase}" OR ` +
    `description:"${phrase}" OR ` +
    `subject:"${phrase}"` +
    `)`;

  const params = new URLSearchParams();

  params.set("q", query);
  params.append("fl[]", "identifier");
  params.append("fl[]", "title");
  params.append("fl[]", "year");
  params.append("fl[]", "description");
  params.append("fl[]", "mediatype");
  params.set("rows", String(limit));
  params.set("page", "1");
  params.set("output", "json");

  const data = await fetchJSON(
    `${ARCHIVE_URL}/advancedsearch.php?${params.toString()}`
  );

  return data.response?.docs || [];
}

// ==========================================
// INTERNET ARCHIVE - RECHERCHE EPISODES
// ==========================================

async function searchArchiveEpisode(
  showTitle,
  episodeTitles,
  season,
  episode,
  limit = 20
) {
  const pad = value => String(value).padStart(2, "0");

  const titles = Array.isArray(episodeTitles)
    ? episodeTitles
    : [episodeTitles];

  const queries = [
    ...titles,
    `${showTitle} S${pad(season)}E${pad(episode)}`,
    `${showTitle} Season ${season} Episode ${episode}`,
    `${showTitle} ${season}x${episode}`,
    showTitle
  ].filter(Boolean);

  const results = [];
  const seen = new Set();

  for (const term of queries) {
    try {
      const docs = await searchArchiveVideos(term, limit);

      for (const doc of docs) {
        if (doc.identifier && !seen.has(doc.identifier)) {
          seen.add(doc.identifier);
          results.push(doc);
        }
      }
    } catch (error) {
      console.error("Archive episode search error:", term, error.message);
    }
  }

  return results;
}

// ==========================================
// VERIFICATION EPISODE
// ==========================================

function isEpisodeMatch(
  item,
  showTitle,
  episodeTitles,
  season,
  episode
) {
  const title = normalizeTitle(item.title || "");
  const description = normalizeTitle(item.description || "");
  const creator = normalizeTitle(item.creator || "");
  const text = `${title} ${description} ${creator}`;
  const showName = normalizeTitle(showTitle);

  const titles = Array.isArray(episodeTitles)
    ? episodeTitles
    : [episodeTitles];

  const pad = value => String(value).padStart(2, "0");

  const patterns = [
    `s${pad(season)}e${pad(episode)}`,
    `season${season}episode${episode}`,
    `${season}x${episode}`
  ];

  const episodeTitleMatch = titles.some(name => {
    const normalized = normalizeTitle(name);
    return normalized.length >= 3 && text.includes(normalized);
  });

  const episodeNumberMatch = patterns.some(pattern =>
    text.includes(pattern)
  );

  const showTitleMatch =
    showName.length >= 3 && text.includes(showName);

  return episodeTitleMatch || (showTitleMatch && episodeNumberMatch);
}

// ==========================================
// HIGHLIGHTLY - OUTILS
// ==========================================

async function highlightlyFetch(path) {
  if (!HIGHLIGHTLY_KEY) {
    throw new Error("HIGHLIGHTLY_API_KEY manquant sur Render.");
  }

  return fetchJSON(`${SPORTS_URL}${path}`, {
    headers: {
      "x-rapidapi-key": HIGHLIGHTLY_KEY
    }
  });
}

function extractFootballMatches(data) {
  return Array.isArray(data.data) ? data.data : [];
}

function extractNBAMatches(data) {
  return Array.isArray(data.data) ? data.data : [];
}

function footballIsLive(match) {
  const state = String(match.state?.description || "").toLowerCase();

  return [
    "first half", "second half", "half time", "extra time",
    "break time", "penalties", "suspended", "interrupted",
    "in progress"
  ].includes(state);
}

function nbaIsLive(match) {
  const state = String(match.state?.description || "").toLowerCase();
  return ["in progress", "end period", "half time"].includes(state);
}

function formatFootballMatch(match) {
  return {
    id: match.id,
    sport: "football",
    league: match.league?.name || "",
    leagueLogo: match.league?.logo || "",
    country: match.country?.name || "",
    homeTeam: match.homeTeam?.name || "",
    awayTeam: match.awayTeam?.name || "",
    homeLogo: match.homeTeam?.logo || "",
    awayLogo: match.awayTeam?.logo || "",
    score: match.state?.score?.current || "0 - 0",
    penalties: match.state?.score?.penalties || null,
    minute: match.state?.clock ?? null,
    status: match.state?.description || "Unknown",
    date: match.date || "",
    live: footballIsLive(match)
  };
}

function sumScore(values) {
  if (!Array.isArray(values)) return 0;
  return values.reduce((total, value) => total + (Number(value) || 0), 0);
}

function formatNBAMatch(match) {
  const score = match.state?.score || {};

  return {
    id: match.id,
    sport: "nba",
    league: match.league || "NBA",
    homeTeam:
      match.homeTeam?.displayName ||
      match.homeTeam?.name || "",
    awayTeam:
      match.awayTeam?.displayName ||
      match.awayTeam?.name || "",
    homeAbbreviation: match.homeTeam?.abbreviation || "",
    awayAbbreviation: match.awayTeam?.abbreviation || "",
    homeLogo: match.homeTeam?.logo || "",
    awayLogo: match.awayTeam?.logo || "",
    homeScore: sumScore(score.homeTeam),
    awayScore: sumScore(score.awayTeam),
    period: match.state?.period ?? null,
    clock: match.state?.clock ?? null,
    status: match.state?.description || "Unknown",
    date: match.date || "",
    live: nbaIsLive(match)
  };
}

// ==========================================
// HIGHLIGHTLY - FOOTBALL
// ==========================================

async function getFootballMatches(date) {
  const params = new URLSearchParams();

  params.set("date", date);
  params.set("timezone", "America/Port-au-Prince");
  params.set("limit", "100");

  const data = await highlightlyFetch(
    `/football/matches?${params.toString()}`
  );

  const matches = extractFootballMatches(data);

  return {
    available: true,
    total: matches.length,
    matches: matches.map(formatFootballMatch),
    plan: data.plan || null
  };
}

// ==========================================
// HIGHLIGHTLY - NBA
// ==========================================

async function getNBAMatches(date) {
  const params = new URLSearchParams();

  params.set("league", "NBA");
  params.set("date", date);
  params.set("limit", "100");

  const data = await highlightlyFetch(
    `/nba/matches?${params.toString()}`
  );

  const matches = extractNBAMatches(data);

  return {
    available: true,
    total: matches.length,
    matches: matches.map(formatNBAMatch),
    plan: data.plan || null
  };
}

// ==========================================
// SPORTS DATA - CACHE
// ==========================================

async function getSportsData(date) {
  const cached = sportsCache.get(date);

  if (cached && Date.now() - cached.time < SPORTS_CACHE_TIME) {
    return cached.data;
  }

  const results = await Promise.allSettled([
    getNBAMatches(date),
    getFootballMatches(date)
  ]);

  const nba = results[0].status === "fulfilled"
    ? results[0].value
    : {
        available: false,
        error: results[0].reason?.message || "NBA indisponible.",
        matches: []
      };

  const football = results[1].status === "fulfilled"
    ? results[1].value
    : {
        available: false,
        error: results[1].reason?.message || "Football indisponible.",
        matches: []
      };

  const output = {
    status: "success",
    date,
    updatedAt: new Date().toISOString(),
    refreshAfter: 60,
    nba,
    football
  };

  sportsCache.set(date, { time: Date.now(), data: output });

  return output;
}

// ==========================================
// ANIMEDOC - CONFIGURATION
// ==========================================

async function animeDocFetch(endpoint, options = {}) {
  const apiKey = process.env.ANIMEDOC_API_KEY;

  if (!apiKey) {
    throw new Error("ANIMEDOC_API_KEY manquante sur Render.");
  }

  return fetchJSON(`${ANIMEDOC_URL}${endpoint}`, {
    ...options,
    headers: {
      "X-API-Key": apiKey,
      "User-Agent": "ZANTHOR-FLIX-ULTRA/4.3",
      ...(options.headers || {})
    }
  });
}

// ==========================================
// ANIMEDOC - STREAM TOKEN
// ==========================================

const animeStreamTokens = new Map();
const ANIME_STREAM_TOKEN_TTL = 10 * 60 * 1000;

function createAnimeStreamToken(videoUrl) {
  const token = randomBytes(32).toString("hex");

  animeStreamTokens.set(token, {
    videoUrl,
    expiresAt: Date.now() + ANIME_STREAM_TOKEN_TTL
  });

  return token;
}

function getAnimeStreamToken(token) {
  const item = animeStreamTokens.get(token);

  if (!item) return null;

  if (Date.now() > item.expiresAt) {
    animeStreamTokens.delete(token);
    return null;
  }

  return item;
}

setInterval(() => {
  const now = Date.now();

  for (const [token, item] of animeStreamTokens.entries()) {
    if (now > item.expiresAt) {
      animeStreamTokens.delete(token);
    }
  }
}, 60 * 1000).unref();

// ==========================================
// ROUTE PRINCIPALE
// ==========================================

app.get("/", (req, res) => {
  res.json({
    name: "ZANTHOR FLIX ULTRA",
    status: "online",
    version: "4.4.0",
    animedoc: Boolean(process.env.ANIMEDOC_API_KEY),
    services: [
      "TMDB",
      "Internet Archive",
      "Series Episodes",
      "Highlightly NBA",
      "Highlightly Football",
      "Streaming Availability",
      "Watchmode Streaming Availability",
      "AnimeDoc Anime",
      "AnimeDoc Stream Proxy",
      "PeerTube"
    ],
    routes: {
      catalog: "/api/catalog",
      search: "/api/search?q=batman",
      archiveSearch: "/api/archive/search?q=film",
      archivePlayback: "/api/archive/TheGeneral",
      moviePlayback: "/api/playback/movie/ID",
      seriesPlayback: "/api/playback/tv/ID",
      episodePlayback: "/api/playback/tv/ID/SEASON/EPISODE",
      animeSearch: "/api/animedoc/search?q=naruto",
      animeDetail: "/api/animedoc/detail?detailPath=DETAIL_PATH",
      animeSources: "/api/animedoc/media-sources",
      animeStream: "/api/animedoc/stream/TOKEN",
      sportsHealth: "/api/sports/health",
      sportsLive: "/api/sports/live",
      sportsToday: "/api/sports/today",
      health: "/api/health",
      peertubeHealth: "/api/peertube/health",
      peertubeSearch: "/api/peertube/search?q=sintel",
      peertubeDetails: "/api/peertube/details/UUID",
      watchmodeSearch: "/api/watchmode/search?q=Breaking%20Bad",
      watchmodeSources: "/api/watchmode/title/3173903/sources?regions=US,CA",
      appUpdate: "/api/app-update",
      appDownload: "/downloads/zanthor-flix.apk"
    }
  });
});

// ==========================================
// HEALTH CHECK
// ==========================================

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    server: "ZANTHOR FLIX ULTRA",
    version: "4.4.0",
    tmdb: Boolean(process.env.TMDB_TOKEN),
    archive: "available",
    highlightly: Boolean(HIGHLIGHTLY_KEY),
    animedoc: Boolean(process.env.ANIMEDOC_API_KEY),
    streaming: Boolean(process.env.STREAMING_API_KEY),
    watchmode: Boolean(process.env.WATCHMODE_API_KEY),
    peertube: "configured"
  });
});

// ==========================================
// SPORTS HEALTH
// ==========================================

app.get("/api/sports/health", (req, res) => {
  res.json({
    highlightly: Boolean(HIGHLIGHTLY_KEY),
    nba: Boolean(HIGHLIGHTLY_KEY),
    football: Boolean(HIGHLIGHTLY_KEY),
    status: HIGHLIGHTLY_KEY ? "configured" : "missing_key"
  });
});

// ==========================================
// SPORTS - MATCHES DU JOUR
// ==========================================

app.get("/api/sports/today", async (req, res) => {
  try {
    const date = req.query.date
      ? String(req.query.date)
      : getHaitiDate();

    if (!validDate(date)) {
      return res.status(400).json({
        error: "Date invalide. Format attendu : YYYY-MM-DD."
      });
    }

    const data = await getSportsData(date);
    res.json(data);
  } catch (error) {
    console.error("Sports today error:", error);

    res.status(500).json({
      status: "error",
      error: "Impossible de charger les matchs."
    });
  }
});

// ==========================================
// SPORTS - MATCHS EN DIRECT
// ==========================================

app.get("/api/sports/live", async (req, res) => {
  try {
    const date = req.query.date
      ? String(req.query.date)
      : getHaitiDate();

    if (!validDate(date)) {
      return res.status(400).json({
        error: "Date invalide. Format attendu : YYYY-MM-DD."
      });
    }

    const data = await getSportsData(date);

    const nbaMatches = data.nba.available
      ? data.nba.matches.filter(match => match.live)
      : [];

    const footballMatches = data.football.available
      ? data.football.matches.filter(match => match.live)
      : [];

    res.json({
      status: "success",
      date,
      updatedAt: data.updatedAt,
      refreshAfter: 60,
      nba: {
        available: data.nba.available,
        total: nbaMatches.length,
        matches: nbaMatches
      },
      football: {
        available: data.football.available,
        total: footballMatches.length,
        matches: footballMatches
      }
    });
  } catch (error) {
    console.error("Sports live error:", error);

    res.status(500).json({
      status: "error",
      error: "Impossible de charger les matchs en direct."
    });
  }
});

// ==========================================
// CATALOGUE COMPLET
// ==========================================

app.get("/api/catalog", async (req, res) => {
  try {
    const page = getPage(req.query.page);

    const requests = await Promise.all([
      tmdb(`/movie/popular?language=fr-FR&page=${page}`),
      tmdb(`/tv/popular?language=fr-FR&page=${page}`),
      tmdb(`/discover/tv?language=fr-FR&with_genres=16&sort_by=popularity.desc&page=${page}`),
      tmdb(`/discover/movie?language=fr-FR&with_genres=28&sort_by=popularity.desc&page=${page}`),
      tmdb(`/discover/movie?language=fr-FR&with_genres=35&sort_by=popularity.desc&page=${page}`),
      tmdb(`/discover/movie?language=fr-FR&with_genres=27&sort_by=popularity.desc&page=${page}`)
    ]);

    const [films, series, animes, action, comedy, horror] = requests;

    res.json({
      page,
      categories: {
        films: films.results || [],
        series: series.results || [],
        animes: animes.results || [],
        action: action.results || [],
        comedy: comedy.results || [],
        horror: horror.results || []
      }
    });
  } catch (error) {
    console.error("Catalog error:", error);

    res.status(500).json({
      error: "Impossible de charger le catalogue.",
      details: error.message
    });
  }
});

// ==========================================
// FILMS POPULAIRES
// ==========================================

app.get("/api/movies/popular", async (req, res) => {
  try {
    const page = getPage(req.query.page);
    const data = await tmdb(`/movie/popular?language=fr-FR&page=${page}`);

    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// TENDANCES
// ==========================================

app.get("/api/movies/trending", async (req, res) => {
  try {
    const data = await tmdb("/trending/movie/week?language=fr-FR");
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// SERIES POPULAIRES
// ==========================================

app.get("/api/series/popular", async (req, res) => {
  try {
    const page = getPage(req.query.page);
    const data = await tmdb(`/tv/popular?language=fr-FR&page=${page}`);

    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// DETAILS SERIE
// ==========================================

app.get("/api/series/:id", async (req, res) => {
  try {
    const id = req.params.id;

    if (!/^\d+$/.test(id)) {
      return res.status(400).json({ error: "Identifiant invalide." });
    }

    const data = await tmdb(`/tv/${id}?language=fr-FR`);
    res.json(data);
  } catch (error) {
    res.status(500).json({
      error: "Impossible de charger la série."
    });
  }
});

// ==========================================
// DETAILS SAISON
// ==========================================

app.get("/api/series/:id/season/:season", async (req, res) => {
  try {
    const { id, season } = req.params;

    if (!/^\d+$/.test(id) || !/^\d+$/.test(season)) {
      return res.status(400).json({
        error: "Identifiant ou saison invalide."
      });
    }

    const data = await tmdb(
      `/tv/${id}/season/${season}?language=fr-FR`
    );

    res.json(data);
  } catch (error) {
    res.status(500).json({
      error: "Impossible de charger la saison."
    });
  }
});

// ==========================================
// RECHERCHE TMDB
// ==========================================

app.get("/api/search", async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();
    const page = getPage(req.query.page);

    if (query.length < 2 || query.length > 100) {
      return res.status(400).json({
        error: "Entre un titre entre 2 et 100 caractères."
      });
    }

    const data = await tmdb(
      `/search/multi?query=${encodeURIComponent(query)}` +
      `&language=fr-FR&page=${page}&include_adult=false`
    );

    const results = (data.results || [])
      .filter(item =>
        item.media_type === "movie" ||
        item.media_type === "tv"
      )
      .map(item => ({
        ...item,
        category: item.media_type === "movie" ? "films" : "series"
      }));

    res.json({
      query,
      page,
      total_pages: data.total_pages || 0,
      total_results: results.length,
      results
    });
  } catch (error) {
    console.error("TMDB Search Error:", error);

    res.status(500).json({
      error: "Impossible d'effectuer la recherche TMDB."
    });
  }
});

// ==========================================
// INTERNET ARCHIVE - RECHERCHE
// ==========================================

app.get("/api/archive/search", async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();

    if (query.length < 2 || query.length > 100) {
      return res.status(400).json({
        available: false,
        message: "Entre un titre entre 2 et 100 caractères."
      });
    }

    const results = await searchArchive(query, 20);
    const compatible = [];

    for (const result of results) {
      if (!result.identifier) continue;

      const item = await getArchiveItem(result.identifier);

      if (item) compatible.push(item);
    }

    res.json({
      available: compatible.length > 0,
      total: compatible.length,
      results: compatible
    });
  } catch (error) {
    console.error("Archive search error:", error);

    res.status(500).json({
      available: false,
      message: "Erreur pendant la recherche Internet Archive."
    });
  }
});

// ==========================================
// PLAYBACK EPISODE - TMDB + ARCHIVE
// ==========================================

app.get("/api/playback/tv/:id/:season/:episode", async (req, res) => {
  try {
    const { id, season, episode } = req.params;

    if (
      !/^\d+$/.test(id) ||
      !/^\d+$/.test(season) ||
      !/^\d+$/.test(episode)
    ) {
      return res.status(400).json({
        available: false,
        message: "ID, saison ou épisode invalide."
      });
    }

    const seasonNumber = Number(season);
    const episodeNumber = Number(episode);

    const [series, episodeFR, episodeEN] = await Promise.all([
      tmdb(`/tv/${id}?language=fr-FR`),
      tmdb(`/tv/${id}/season/${season}/episode/${episode}?language=fr-FR`),
      tmdb(`/tv/${id}/season/${season}/episode/${episode}?language=en-US`)
        .catch(() => null)
    ]);

    const showTitle = series.name || series.original_name || "";
    const episodeTitles = [episodeFR.name, episodeEN?.name].filter(Boolean);

    if (!showTitle || episodeTitles.length === 0) {
      return res.status(404).json({
        available: false,
        message: "Série ou épisode introuvable sur TMDB."
      });
    }

    const candidates = await searchArchiveEpisode(
      showTitle,
      episodeTitles,
      seasonNumber,
      episodeNumber,
      20
    );

    for (const candidate of candidates) {
      if (!candidate.identifier) continue;

      const item = await getArchiveItem(candidate.identifier);

      if (!item || !item.videoUrl) continue;

      if (!isEpisodeMatch(
        item,
        showTitle,
        episodeTitles,
        seasonNumber,
        episodeNumber
      )) continue;

      return res.json({
        available: true,
        type: "tv",
        id,
        series: showTitle,
        season: seasonNumber,
        episode: episodeNumber,
        episodeTitle: episodeFR.name || episodeEN?.name || "",
        videoUrl: item.videoUrl,
        downloadUrl: item.downloadUrl,
        license: item.license,
        sourcePage: item.sourcePage,
        source: "Internet Archive"
      });
    }

    return res.status(404).json({
      available: false,
      series: showTitle,
      season: seasonNumber,
      episode: episodeNumber,
      episodeTitle: episodeFR.name || "",
      searchedTitles: episodeTitles,
      checkedItems: candidates.length,
      message:
        "Aucun épisode correspondant avec une licence compatible n'a été trouvé."
    });
  } catch (error) {
    console.error("Episode playback error:", error.stack || error.message);

    return res.status(500).json({
      available: false,
      message: "Erreur pendant la recherche de l'épisode."
    });
  }
});

// ==========================================
// PLAYBACK - TMDB + INTERNET ARCHIVE
// FILMS ET SERIES
// ==========================================

app.get("/api/playback/:type/:id", async (req, res) => {
  try {
    const { type, id } = req.params;

    if (!["movie", "tv"].includes(type)) {
      return res.status(400).json({
        available: false,
        message: "Type de contenu invalide."
      });
    }

    if (!/^\d+$/.test(id)) {
      return res.status(400).json({
        available: false,
        message: "Identifiant invalide."
      });
    }

    const details = await tmdb(`/${type}/${id}?language=fr-FR`);

    const titles = [
      details.title,
      details.original_title,
      details.name,
      details.original_name
    ].filter(Boolean);

    if (titles.length === 0) {
      return res.status(404).json({
        available: false,
        message: "Titre introuvable sur TMDB."
      });
    }

    const expectedTitles = new Set(titles.map(normalizeTitle));
    const allDocs = [];
    const seen = new Set();

    for (const title of titles) {
      try {
        const docs = await searchArchive(title, 15);

        for (const doc of docs) {
          if (doc.identifier && !seen.has(doc.identifier)) {
            seen.add(doc.identifier);
            allDocs.push(doc);
          }
        }
      } catch (searchError) {
        console.error("Archive search error:", title, searchError.message);
      }
    }

    for (const candidate of allDocs) {
      const archiveTitle = normalizeTitle(candidate.title || "");

      if (!expectedTitles.has(archiveTitle)) continue;

      const item = await getArchiveItem(candidate.identifier);

      if (!item || !item.videoUrl) continue;

      return res.json({
        available: true,
        type,
        id,
        title: details.title || details.name || "",
        originalTitle: details.original_title || details.original_name || "",
        videoUrl: item.videoUrl,
        downloadUrl: item.downloadUrl,
        license: item.license,
        sourcePage: item.sourcePage,
        source: "Internet Archive"
      });
    }

    return res.status(404).json({
      available: false,
      title: details.title || details.name || "",
      searchedTitles: titles,
      checkedItems: allDocs.length,
      message:
        "Aucune vidéo correspondante avec une licence compatible n'a été trouvée sur Internet Archive."
    });
  } catch (error) {
    console.error("Playback error:", error.stack || error.message);

    return res.status(500).json({
      available: false,
      message: "Erreur pendant la recherche vidéo."
    });
  }
});

// ==========================================
// BANDES-ANNONCES TMDB
// ==========================================

app.get("/api/:type/:id/videos", async (req, res) => {
  try {
    const { type, id } = req.params;

    if (!["movie", "tv"].includes(type)) {
      return res.status(400).json({
        error: "Type de contenu invalide."
      });
    }

    if (!/^\d+$/.test(id)) {
      return res.status(400).json({
        error: "Identifiant invalide."
      });
    }

    const data = await tmdb(`/${type}/${id}/videos?language=fr-FR`);

    res.json(data);
  } catch (error) {
    res.status(500).json({
      error: "Impossible de récupérer les bandes-annonces."
    });
  }
});

// ==========================================
// MULTI-COUNTRY WATCH PROVIDERS
// ==========================================

app.get("/api/watch-providers/:type/:id", async (req, res) => {
  try {
    const { type, id } = req.params;

    if (!["movie", "tv"].includes(type)) {
      return res.status(400).json({
        available: false,
        message: "Type invalide."
      });
    }

    if (!/^\d+$/.test(id)) {
      return res.status(400).json({
        available: false,
        message: "ID TMDB invalide."
      });
    }

    const countries = [
      { code: "HT", name: "Haiti" },
      { code: "US", name: "United States" },
      { code: "CA", name: "Canada" },
      { code: "FR", name: "France" },
      { code: "BE", name: "Belgium" }
    ];

    const data = await tmdb(`/${type}/${id}/watch/providers`);
    const results = data.results || {};
    const platforms = [];

    for (const country of countries) {
      const info = results[country.code];

      if (!info) continue;

      const providers = [
        ...(info.flatrate || []).map(p => ({
          ...p,
          availability: "stream"
        })),
        ...(info.rent || []).map(p => ({
          ...p,
          availability: "rent"
        })),
        ...(info.buy || []).map(p => ({
          ...p,
          availability: "buy"
        }))
      ];

      if (providers.length > 0) {
        platforms.push({
          country: country.name,
          region: country.code,
          link: info.link || null,
          providers
        });
      }
    }

    return res.json({
      available: platforms.length > 0,
      title: "Legal Watch Providers",
      searchedCountries: countries.map(c => c.code),
      totalCountries: platforms.length,
      platforms,
      message: platforms.length > 0
        ? "Plateformes trouvées."
        : "Aucune plateforme référencée dans les pays recherchés."
    });
  } catch (error) {
    console.error("MULTI PROVIDERS ERROR:", error);

    return res.status(500).json({
      available: false,
      message: "Erreur pendant la recherche des plateformes."
    });
  }
});

// ==========================================
// WATCHMODE - RECHERCHE ET DISPONIBILITE
// ==========================================

async function watchmodeFetch(path, query = {}) {
  const apiKey = process.env.WATCHMODE_API_KEY;
  if (!apiKey) throw new Error("WATCHMODE_API_KEY manquante sur Render.");

  const url = new URL("https://api.watchmode.com/v1" + path);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      url.searchParams.set(key, String(value));
    }
  }

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: {
      "X-API-Key": apiKey,
      "Accept": "application/json",
      "User-Agent": "ZANTHOR-FLIX-ULTRA/4.4"
    },
    signal: AbortSignal.timeout(30000)
  });

  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { data = { message: "Réponse Watchmode non JSON." }; }

  if (!response.ok) {
    const error = new Error(data.statusMessage || data.message || `Watchmode HTTP ${response.status}`);
    error.status = response.status;
    error.details = data;
    throw error;
  }
  return data;
}

// Recherche un titre Watchmode à partir de son nom.
app.get("/api/watchmode/search", async (req, res) => {
  try {
    const query = String(req.query.q || req.query.search_value || "").trim();
    if (!query || query.length > 120) {
      return res.status(400).json({
        available: false,
        message: "Ajoutez un titre (1 à 120 caractères)."
      });
    }

    const data = await watchmodeFetch("/search/", {
      search_field: "name",
      search_value: query,
      types: "movie,tv"
    });

    return res.json({
      available: Array.isArray(data.title_results) && data.title_results.length > 0,
      query,
      results: data.title_results || [],
      source: "Watchmode"
    });
  } catch (error) {
    console.error("Watchmode search error:", error.message);
    return res.status(error.status || 500).json({
      available: false,
      message: error.message || "Recherche Watchmode impossible.",
      details: error.details || undefined
    });
  }
});

// Renvoie les services où un film ou une série est référencé.
// title_id accepte un ID Watchmode, IMDb (tt...) ou TMDB (movie-123 / tv-123).
app.get("/api/watchmode/title/:id/sources", async (req, res) => {
  try {
    const titleId = String(req.params.id || "").trim();
    if (!/^(\d{1,12}|tt\d{5,12}|(?:movie|tv)-\d{1,12})$/i.test(titleId)) {
      return res.status(400).json({
        available: false,
        message: "Identifiant Watchmode, IMDb ou TMDB invalide."
      });
    }

    const regions = String(req.query.regions || "").trim().toUpperCase();
    if (regions && !/^[A-Z]{2}(,[A-Z]{2}){0,9}$/.test(regions)) {
      return res.status(400).json({
        available: false,
        message: "Régions invalides. Exemple : regions=US,CA."
      });
    }

    const data = await watchmodeFetch(
      `/title/${encodeURIComponent(titleId)}/sources/`,
      { regions: regions || undefined }
    );
    const sources = Array.isArray(data) ? data : (data.sources || data.results || []);

    return res.json({
      available: sources.length > 0,
      titleId,
      regions: regions || "plan_default",
      total: sources.length,
      sources,
      source: "Watchmode",
      note: "Watchmode fournit les disponibilités et les liens vers les services, pas les flux vidéo directs."
    });
  } catch (error) {
    console.error("Watchmode sources error:", error.message);
    return res.status(error.status || 500).json({
      available: false,
      titleId: req.params.id,
      message: error.message || "Disponibilités Watchmode indisponibles.",
      details: error.details || undefined
    });
  }
});

// ==========================================
// STREAMING AVAILABILITY
// ==========================================

app.get("/api/streaming/:type/:id", async (req, res) => {
  try {
    const type = req.params.type;
    const id = req.params.id;

    if (!["movie", "tv"].includes(type) || !/^\d+$/.test(id)) {
      return res.status(400).json({
        available: false,
        message: "Type ou ID invalide."
      });
    }

    const apiKey = process.env.STREAMING_API_KEY;

    if (!apiKey) {
      return res.status(500).json({
        available: false,
        message: "STREAMING_API_KEY manquante sur Render."
      });
    }

    const endpoint =
      "https://api.movieofthenight.com/v4/shows/" + type + "/" + id;

    const response = await fetch(endpoint, {
      method: "GET",
      headers: { "X-API-Key": apiKey },
      signal: AbortSignal.timeout(60000)
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        available: false,
        apiError: data
      });
    }

    const countryOptions = data.streamingOptions || {};
    const countries = ["ht", "us", "ca", "fr", "be"];
    const platforms = {};

    countries.forEach(country => {
      platforms[country.toUpperCase()] = countryOptions[country] || [];
    });

    return res.json({
      available: countries.some(country =>
        (countryOptions[country] || []).length > 0
      ),
      title: data.title || "",
      showType: data.showType || "",
      tmdbId: data.tmdbId || "",
      imdbId: data.imdbId || "",
      streamingOptions: platforms,
      source: "Streaming Availability API"
    });
  } catch (error) {
    console.error("STREAMING API ERROR:", error);

    return res.status(500).json({
      available: false,
      message: "Erreur de connexion Streaming Availability."
    });
  }
});

// ==========================================
// INTERNET ARCHIVE DIRECT PLAYBACK
// ==========================================

app.get("/api/archive/:identifier", async (req, res) => {
  try {
    const identifier = String(req.params.identifier || "");
    const item = await getArchiveItem(identifier);

    if (!item) {
      return res.json({
        available: false,
        message: "Licence vidéo non vérifiée ou fichier vidéo absent."
      });
    }

    return res.json({
      available: true,
      title: item.title,
      identifier: item.id,
      videoUrl: item.videoUrl,
      downloadUrl: item.downloadUrl,
      license: item.license,
      sourcePage: item.sourcePage,
      source: "Internet Archive"
    });
  } catch (error) {
    console.error("Archive playback error:", error);

    return res.status(500).json({
      available: false,
      message: "Impossible de récupérer la vidéo."
    });
  }
});

// ==========================================
// ANIMEDOC - RECHERCHE ANIME
// ==========================================

app.get("/api/animedoc/search", async (req, res) => {
  try {
    const keyword = String(req.query.q || "").trim();
    const page = getPage(req.query.page);

    const perPage = Math.min(
      Math.max(Math.floor(Number(req.query.perPage) || 15), 1),
      30
    );

    if (keyword.length < 2 || keyword.length > 80) {
      return res.status(400).json({
        available: false,
        message: "Mot-clé invalide."
      });
    }

    const data = await animeDocFetch("/search/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keyword, page, perPage })
    });

    if (data.code !== 0) {
      return res.status(502).json({
        available: false,
        message: "AnimeDoc n'a pas pu effectuer la recherche.",
        result: data
      });
    }

    const items = Array.isArray(data.data?.items)
      ? data.data.items.filter(item => item.isPornographic !== true)
      : [];

    return res.json({
      available: true,
      query: keyword,
      page,
      pager: data.data?.pager || {},
      total: items.length,
      results: items,
      source: "AnimeDoc"
    });
  } catch (error) {
    console.error("AnimeDoc search:", error.message);

    return res.status(500).json({
      available: false,
      message: "Erreur pendant la recherche AnimeDoc."
    });
  }
});

// ==========================================
// ANIMEDOC - DETAILS ANIME
// ==========================================

app.get("/api/animedoc/detail", async (req, res) => {
  try {
    const detailPath = String(req.query.detailPath || "").trim();

    if (
      !detailPath ||
      detailPath.length > 200 ||
      !/^[a-zA-Z0-9_-]+$/.test(detailPath)
    ) {
      return res.status(400).json({
        available: false,
        message: "detailPath invalide."
      });
    }

    const params = new URLSearchParams({ detailPath });
    const data = await animeDocFetch("/detail/?" + params.toString());

    if (data.code !== 0 || !data.data?.subject) {
      return res.status(404).json({
        available: false,
        message: "Détails de l'anime introuvables.",
        result: data
      });
    }

    if (data.data.subject.isPornographic === true) {
      return res.status(403).json({
        available: false,
        message: "Contenu non disponible."
      });
    }

    return res.json({
      available: true,
      subject: data.data.subject,
      resource: data.data.resource || null,
      metadata: data.data.metadata || null,
      accessStrategy: data.data.accessStrategy || null,
      adUnlockRequired: data.data.adUnlockRequired || false,
      unlockEpisodeCount: data.data.unlockEpisodeCount || 0,
      source: "AnimeDoc"
    });
  } catch (error) {
    console.error("AnimeDoc detail:", error.message);

    return res.status(500).json({
      available: false,
      message: "Erreur pendant le chargement des détails."
    });
  }
});

// ==========================================
// ANIMEDOC - TEST DE CONNEXION
// ==========================================

app.get("/api/test-animedoc", async (req, res) => {
  try {
    const apiKey = process.env.ANIMEDOC_API_KEY;
    const testToken = process.env.ANIMEDOC_TEST_TOKEN;

    if (!apiKey) {
      return res.status(500).json({
        available: false,
        message: "ANIMEDOC_API_KEY manquante sur Render."
      });
    }

    const receivedToken = String(
      req.headers["x-test-token"] || ""
    ).trim();

    if (!testToken || receivedToken !== String(testToken).trim()) {
      return res.status(401).json({
        available: false,
        message: "Accès non autorisé."
      });
    }

    const keyword = String(req.query.q || "naruto").trim();

    if (keyword.length < 2 || keyword.length > 80) {
      return res.status(400).json({
        available: false,
        message: "Mot-clé invalide."
      });
    }

    const response = await fetch(`${ANIMEDOC_URL}/search/`, {
      method: "POST",
      headers: {
        "X-API-Key": apiKey,
        "Content-Type": "application/json",
        "User-Agent": "ZANTHOR-FLIX-ULTRA/4.3"
      },
      body: JSON.stringify({
        keyword,
        page: 1,
        perPage: 15
      }),
      signal: AbortSignal.timeout(30000)
    });

    const raw = await response.text();
    let data;

    try {
      data = JSON.parse(raw);
    } catch (parseError) {
      data = { response: raw.slice(0, 2000) };
    }

    return res.status(response.ok ? 200 : response.status).json({
      available: response.ok,
      httpStatus: response.status,
      keyword,
      result: data
    });
  } catch (error) {
    console.error("AnimeDoc test error:", error.message);

    return res.status(500).json({
      available: false,
      message: "Erreur pendant le test AnimeDoc.",
      details: error.message
    });
  }
});

// ==========================================
// ANIMEDOC - PAGE DE TEST
// ==========================================

app.get("/animedoc-test", (req, res) => {
  res.type("html").send(`
<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AnimeDoc Test - ZANTHOR FLIX</title>
<style>
body {
  background:#080808;
  color:white;
  font-family:Arial;
  padding:25px;
}
input,button {
  width:100%;
  padding:14px;
  margin:10px 0;
  box-sizing:border-box;
  border-radius:8px;
}
input {
  background:#181818;
  color:white;
  border:1px solid #444;
}
button {
  background:#00a86b;
  color:white;
  border:0;
  font-weight:bold;
}
pre {
  background:#151515;
  padding:15px;
  white-space:pre-wrap;
  overflow-wrap:anywhere;
}
</style>
</head>
<body>
<h2>ZANTHOR FLIX</h2>
<h3>Test de connexion AnimeDoc</h3>
<input id="token" type="password" placeholder="Entre ton ANIMEDOC_TEST_TOKEN">
<input id="keyword" value="naruto" placeholder="Nom de l'anime">
<button onclick="testAnime()">TESTER ANIMEDOC</button>
<button onclick="testAnimeDetail()">TESTER DÉTAIL ANIME</button>
<pre id="result">En attente du test...</pre>
<script>
async function testAnime() {
  const token = document.getElementById("token").value;
  const keyword = document.getElementById("keyword").value.trim();
  const output = document.getElementById("result");

  if (!token || !keyword) {
    output.textContent = "Entre le token et le nom de l'anime.";
    return;
  }

  output.textContent = "Recherche en cours...";

  try {
    const response = await fetch(
      "/api/test-animedoc?q=" + encodeURIComponent(keyword),
      { headers: { "x-test-token": token } }
    );

    const data = await response.json();
    output.textContent = JSON.stringify(data, null, 2);
  } catch (error) {
    output.textContent = "Erreur : " + error.message;
  }
}

async function testAnimeDetail() {
  const token = document.getElementById("token").value.trim();
  const detailPath = prompt("Entre le detailPath de l'anime :");

  if (!detailPath) return;

  const resultBox = document.getElementById("result");
  resultBox.textContent = "Chargement...";

  try {
    const response = await fetch(
      "/api/test-animedoc-detail?detailPath=" +
      encodeURIComponent(detailPath),
      { headers: { "x-test-token": token } }
    );

    const data = await response.json();
    resultBox.textContent = JSON.stringify(data, null, 2);
  } catch (error) {
    resultBox.textContent = error.message;
  }
}
</script>
</body>
</html>
  `);
});

// ==========================================
// ANIMEDOC - TEST DETAILS
// ==========================================

app.get("/api/test-animedoc-detail", async (req, res) => {
  try {
    const apiKey = process.env.ANIMEDOC_API_KEY;
    const testToken = process.env.ANIMEDOC_TEST_TOKEN;

    const receivedToken = String(
      req.headers["x-test-token"] || ""
    ).trim();

    if (!apiKey) {
      return res.status(500).json({
        available: false,
        message: "ANIMEDOC_API_KEY manquante."
      });
    }

    if (!testToken || receivedToken !== String(testToken).trim()) {
      return res.status(401).json({
        available: false,
        message: "Accès non autorisé."
      });
    }

    const detailPath = String(req.query.detailPath || "").trim();

    if (
      !detailPath ||
      detailPath.length > 200 ||
      !/^[a-zA-Z0-9_-]+$/.test(detailPath)
    ) {
      return res.status(400).json({
        available: false,
        message: "detailPath invalide."
      });
    }

    const params = new URLSearchParams({ detailPath });

    const upstream = await fetch(
      `${ANIMEDOC_URL}/detail/?${params.toString()}`,
      {
        headers: { "X-API-Key": apiKey },
        signal: AbortSignal.timeout(30000)
      }
    );

    const result = await upstream.json();

    return res.status(upstream.status).json({
      available: upstream.ok,
      httpStatus: upstream.status,
      result
    });
  } catch (error) {
    console.error("AnimeDoc detail error:", error.message);

    return res.status(500).json({
      available: false,
      message: "Erreur pendant le test Detail API.",
      details: error.message
    });
  }
});

// ==========================================
// ANIMEDOC - MEDIA SOURCES
// ==========================================

app.get("/api/animedoc/media-sources", async (req, res) => {
  try {
    const subjectId = String(req.query.subjectId || "").trim();
    const detailPath = String(req.query.detailPath || "").trim();

    const se = Number(req.query.se ?? 0);
    const ep = Number(req.query.ep ?? 0);

    if (
      !/^\d{1,25}$/.test(subjectId) ||
      !/^[a-zA-Z0-9_-]{1,200}$/.test(detailPath) ||
      !Number.isInteger(se) ||
      !Number.isInteger(ep) ||
      se < 0 ||
      ep < 0
    ) {
      return res.status(400).json({
        available: false,
        message: "Paramètres invalides."
      });
    }

    const params = new URLSearchParams({
      subjectId,
      detailPath,
      se: String(se),
      ep: String(ep)
    });

    const data = await animeDocFetch(
      "/media-sources/?" + params.toString()
    );

    if (data.code !== 0) {
      return res.status(502).json({
        available: false,
        message: "Sources vidéo indisponibles.",
        result: data
      });
    }

    const media = data.data || {};

    const rawDownloads = Array.isArray(media.downloads)
      ? media.downloads
      : [];

    const downloads = rawDownloads
      .filter(item => {
        if (!item || item.vipLocked === true || !item.url) {
          return false;
        }

        try {
          const parsed = new URL(String(item.url));
          return parsed.protocol === "https:";
        } catch (error) {
          return false;
        }
      })
      .map(item => {
        const token = createAnimeStreamToken(String(item.url));
        const streamPath = `/api/animedoc/stream/${token}`;
        const { url, ...safeItem } = item;

        return {
          ...safeItem,
          streamUrl: streamPath,
          streamTokenExpiresIn: ANIME_STREAM_TOKEN_TTL / 1000
        };
      });

    const playable =
      media.playable === true &&
      media.hasResource === true &&
      media.vipLocked !== true &&
      downloads.length > 0;

    return res.json({
      available: playable,
      playable: media.playable === true,
      hasResource: media.hasResource === true,
      vipLocked: media.vipLocked === true,
      resolved: media.resolved || null,
      downloads,
      captions: Array.isArray(media.captions) ? media.captions : [],
      streamProxy: true,
      source: "AnimeDoc"
    });
  } catch (error) {
    console.error("AnimeDoc media sources:", error.message);

    return res.status(500).json({
      available: false,
      message: "Erreur pendant la récupération des sources."
    });
  }
});

// ==========================================
// ANIMEDOC - STREAM PROXY
// ==========================================

app.get("/api/animedoc/stream/:token", async (req, res) => {
  try {
    const token = String(req.params.token || "");

    if (!/^[a-f0-9]{64}$/i.test(token)) {
      return res.status(400).json({
        available: false,
        message: "Token de streaming invalide."
      });
    }

    const saved = getAnimeStreamToken(token);

    if (!saved) {
      return res.status(410).json({
        available: false,
        message: "Lien expiré. Recharge les sources de l'épisode."
      });
    }

    const apiKey = process.env.ANIMEDOC_API_KEY;

    if (!apiKey) {
      return res.status(503).json({
        available: false,
        message: "ANIMEDOC_API_KEY manquante sur Render."
      });
    }

    const upstreamURL =
      `${ANIMEDOC_URL}/stream-file/?video_url=` +
      encodeURIComponent(saved.videoUrl);

    const headers = {
      "X-API-Key": apiKey,
      "User-Agent": "ZANTHOR-FLIX-ULTRA/4.3"
    };

    if (req.headers.range) {
      headers.Range = req.headers.range;
    }

    const upstream = await fetch(upstreamURL, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(120000)
    });

    if (!upstream.ok && upstream.status !== 206) {
      const errorText = await upstream.text().catch(() => "");

      console.error(
        "AnimeDoc stream upstream error:",
        upstream.status,
        errorText.slice(0, 500)
      );

      return res.status(upstream.status).json({
        available: false,
        message:
          upstream.status === 401 || upstream.status === 403
            ? "AnimeDoc refuse le Stream Proxy. Vérifie les droits de ton plan API."
            : "AnimeDoc n'a pas pu fournir le flux vidéo.",
        upstreamStatus: upstream.status
      });
    }

    if (!upstream.body) {
      return res.status(502).json({
        available: false,
        message: "Flux vidéo vide."
      });
    }

    const headersToForward = [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
      "last-modified",
      "etag"
    ];

    for (const name of headersToForward) {
      const value = upstream.headers.get(name);

      if (value) res.setHeader(name, value);
    }

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(upstream.status);

    const stream = Readable.fromWeb(upstream.body);

    stream.on("error", error => {
      console.error("AnimeDoc proxy stream error:", error.message);

      if (!res.headersSent) {
        res.status(502).end("Erreur du flux vidéo.");
      } else {
        res.destroy(error);
      }
    });

    req.on("close", () => {
      if (!res.writableEnded) stream.destroy();
    });

    stream.pipe(res);
  } catch (error) {
    console.error("AnimeDoc stream proxy error:", error.message);

    if (!res.headersSent) {
      res.status(502).json({
        available: false,
        message: "Erreur pendant le transfert du flux AnimeDoc."
      });
    } else {
      res.destroy(error);
    }
  }
});

// ==========================================
// ZANTHOR FLIX ULTRA - EXPLORER
// FILMS + SERIES + ANIME
// ==========================================

function explorerType(value) {
  const type = String(value || "movie").toLowerCase();

  if (["movie", "film", "films"].includes(type)) return "movie";
  if (["tv", "series", "serie"].includes(type)) return "tv";
  if (["anime", "animes", "animé", "animés"].includes(type)) return "anime";

  return null;
}

function explorerCategory(item, type) {
  if (type === "movie" || item.media_type === "movie") return "films";

  if (
    type === "anime" ||
    (
      item.genre_ids &&
      item.genre_ids.includes(16) &&
      item.origin_country &&
      item.origin_country.includes("JP")
    )
  ) {
    return "animes";
  }

  return "series";
}

// ==========================================
// EXPLORER - FILMS A VENIR
// ==========================================

app.get("/api/explorer/upcoming", async (req, res) => {
  try {
    const type = explorerType(req.query.type || "movie");
    const page = getPage(req.query.page);

    if (!type) {
      return res.status(400).json({
        available: false,
        error: "Type invalide. Utilise movie, series ou anime."
      });
    }

    const today = getHaitiDate();
    let endpoint = "";

    if (type === "movie") {
      endpoint =
        `/movie/upcoming?language=fr-FR&region=HT&page=${page}`;
    } else {
      const filters = type === "anime"
        ? "&with_genres=16&with_origin_country=JP"
        : "";

      endpoint =
        `/discover/tv?language=fr-FR` +
        `&first_air_date.gte=${today}` +
        `&sort_by=first_air_date.asc` +
        `&include_adult=false${filters}&page=${page}`;
    }

    const data = await tmdb(endpoint);

    const results = (data.results || [])
      .filter(item => {
        const date = type === "movie"
          ? item.release_date
          : item.first_air_date;

        return date && date >= today;
      })
      .map(item => ({
        ...item,
        media_type: type === "movie" ? "movie" : "tv",
        category: type === "movie"
          ? "films"
          : type === "anime" ? "animes" : "series"
      }));

    return res.json({
      available: true,
      type,
      page,
      date: today,
      total_pages: data.total_pages || 0,
      total_results: data.total_results || results.length,
      results,
      source: "TMDB"
    });
  } catch (error) {
    console.error("Explorer upcoming error:", error);

    return res.status(500).json({
      available: false,
      error: "Impossible de charger les prochaines sorties."
    });
  }
});

// ==========================================
// EXPLORER - SERIES A VENIR
// ==========================================

app.get("/api/explorer/series", async (req, res) => {
  try {
    const page = getPage(req.query.page);
    const today = getHaitiDate();

    const data = await tmdb(
      `/discover/tv?language=fr-FR` +
      `&first_air_date.gte=${today}` +
      `&sort_by=first_air_date.asc` +
      `&include_adult=false&page=${page}`
    );

    const results = (data.results || []).map(item => ({
      ...item,
      media_type: "tv",
      category: "series"
    }));

    return res.json({
      available: true,
      type: "series",
      page,
      date: today,
      total_pages: data.total_pages || 0,
      total_results: data.total_results || results.length,
      results,
      source: "TMDB"
    });
  } catch (error) {
    console.error("Explorer series error:", error);

    return res.status(500).json({
      available: false,
      error: "Impossible de charger les séries à venir."
    });
  }
});

// ==========================================
// EXPLORER - ANIMES A VENIR
// ==========================================

app.get("/api/explorer/anime", async (req, res) => {
  try {
    const page = getPage(req.query.page);
    const today = getHaitiDate();

    const data = await tmdb(
      `/discover/tv?language=fr-FR` +
      `&with_genres=16` +
      `&with_origin_country=JP` +
      `&first_air_date.gte=${today}` +
      `&sort_by=first_air_date.asc` +
      `&include_adult=false&page=${page}`
    );

    const results = (data.results || []).map(item => ({
      ...item,
      media_type: "tv",
      category: "animes"
    }));

    return res.json({
      available: true,
      type: "anime",
      page,
      date: today,
      total_pages: data.total_pages || 0,
      total_results: data.total_results || results.length,
      results,
      source: "TMDB"
    });
  } catch (error) {
    console.error("Explorer anime error:", error);

    return res.status(500).json({
      available: false,
      error: "Impossible de charger les animés à venir."
    });
  }
});

// ==========================================
// EXPLORER - RECHERCHE
// ==========================================

app.get("/api/explorer/search", async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();
    const type = explorerType(req.query.type || "movie");
    const page = getPage(req.query.page);

    if (query.length < 2 || query.length > 100) {
      return res.status(400).json({
        available: false,
        error: "Entre un titre entre 2 et 100 caractères."
      });
    }

    if (!type) {
      return res.status(400).json({
        available: false,
        error: "Type de recherche invalide."
      });
    }

    let endpoint = "";

    if (type === "movie") {
      endpoint =
        `/search/movie?query=${encodeURIComponent(query)}` +
        `&language=fr-FR&page=${page}&include_adult=false`;
    } else {
      endpoint =
        `/search/tv?query=${encodeURIComponent(query)}` +
        `&language=fr-FR&page=${page}&include_adult=false`;
    }

    const data = await tmdb(endpoint);
    let results = data.results || [];

    if (type === "anime") {
      results = results.filter(item =>
        Array.isArray(item.genre_ids) &&
        item.genre_ids.includes(16) &&
        Array.isArray(item.origin_country) &&
        item.origin_country.includes("JP")
      );
    }

    results = results.map(item => ({
      ...item,
      media_type: type === "movie" ? "movie" : "tv",
      category: type === "movie"
        ? "films"
        : type === "anime" ? "animes" : "series"
    }));

    return res.json({
      available: true,
      query,
      type,
      page,
      total_pages: data.total_pages || 0,
      total_results: results.length,
      results,
      source: "TMDB"
    });
  } catch (error) {
    console.error("Explorer search error:", error);

    return res.status(500).json({
      available: false,
      error: "Impossible d'effectuer la recherche Explorer."
    });
  }
});

// ==========================================
// EXPLORER - DETAILS
// ==========================================

app.get("/api/explorer/details/:type/:id", async (req, res) => {
  try {
    const type = explorerType(req.params.type);
    const id = String(req.params.id || "");

    if (!type || !/^\d+$/.test(id)) {
      return res.status(400).json({
        available: false,
        error: "Type ou identifiant invalide."
      });
    }

    const mediaType = type === "movie" ? "movie" : "tv";

    const data = await tmdb(
      `/${mediaType}/${id}?language=fr-FR&append_to_response=videos,credits`
    );

    return res.json({
      available: true,
      type,
      category: type === "movie"
        ? "films"
        : type === "anime" ? "animes" : "series",
      details: {
        ...data,
        media_type: mediaType
      },
      source: "TMDB"
    });
  } catch (error) {
    console.error("Explorer details error:", error);

    return res.status(500).json({
      available: false,
      error: "Impossible de charger les détails."
    });
  }
});

// ==========================================
// PEERTUBE - HEALTH
// ==========================================

app.get("/api/peertube/health", async (req, res) => {
  try {
    const data = await peerTubeFetch("/api/v1/config");

    res.json({
      available: true,
      status: "online",
      instance: PEERTUBE_URL,
      name: data.instance?.name || "PeerTube",
      source: "PeerTube"
    });
  } catch (error) {
    res.status(503).json({
      available: false,
      status: "offline",
      message: "Instance PeerTube indisponible."
    });
  }
});

// ==========================================
// PEERTUBE - RECHERCHE VIDEO CORRIGEE
// ==========================================

app.get("/api/peertube/search", async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();
    const page = getPage(req.query.page);

    const count = Math.min(
      Math.max(Number(req.query.limit) || 20, 1),
      50
    );

    if (query.length < 2 || query.length > 100) {
      return res.status(400).json({
        available: false,
        message: "Entre un titre entre 2 et 100 caractères."
      });
    }

    const params = new URLSearchParams({
      search: query,
      start: String((page - 1) * count),
      count: String(count),
      sort: "-match",
      nsfw: "false",
      includeFiles: "true"
    });

    const data = await peerTubeFetch(
      `/api/v1/search/videos?${params.toString()}`
    );

    const rawVideos = Array.isArray(data.data)
      ? data.data
      : [];

    const videos = rawVideos
      .filter(video => {
        const privacyId = video.privacy?.id;

        return (
          (privacyId === undefined ||
            privacyId === null ||
            privacyId === 1) &&
          video.isLive !== true
        );
      })
      .map(normalizePeerTubeVideo);

    return res.json({
      available: videos.length > 0,
      query,
      page,
      total: data.total || 0,
      returned: videos.length,
      results: videos,
      source: "PeerTube",
      instance: PEERTUBE_URL
    });
  } catch (error) {
    console.error("PeerTube search error:", error.message);

    return res.status(500).json({
      available: false,
      message: "Impossible de rechercher sur PeerTube.",
      details: error.message
    });
  }
});

// ==========================================
// PEERTUBE - DETAILS VIDEO CORRIGES
// ==========================================

app.get("/api/peertube/details/:uuid", async (req, res) => {
  try {
    const uuid = String(req.params.uuid || "");

    if (!/^[a-f0-9-]{36}$/i.test(uuid)) {
      return res.status(400).json({
        available: false,
        message: "UUID PeerTube invalide."
      });
    }

    const video = await peerTubeFetch(
      `/api/v1/videos/${encodeURIComponent(uuid)}?includeFiles=true`
    );

    if (
      video.privacy?.id !== undefined &&
      video.privacy.id !== 1
    ) {
      return res.status(403).json({
        available: false,
        message: "Cette vidéo n'est pas publique."
      });
    }

    const result = normalizePeerTubeVideo(video);

    return res.json({
      available: true,
      playable: result.playable,
      ...result
    });
  } catch (error) {
    console.error("PeerTube details error:", error.message);

    return res.status(500).json({
      available: false,
      message: "Impossible de récupérer les détails PeerTube.",
      details: error.message
    });
  }
});

// ==========================================
// ZANTHOR FLIX - APK AUTO UPDATE (FORCED)
// Déposer le fichier APK dans ./downloads/zanthor-flix.apk
// Configurer les variables Render décrites dans le guide.
// ==========================================

app.use(
  "/downloads",
  express.static("downloads", {
    dotfiles: "deny",
    index: false,
    fallthrough: true,
    maxAge: "1h"
  })
);

app.get("/api/app-update", (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");

  const version = String(process.env.ZANTHOR_APP_VERSION || "").trim();
  const versionCode = Number.parseInt(
    String(process.env.ZANTHOR_APP_VERSION_CODE || ""),
    10
  );
  const downloadUrl = String(
    process.env.ZANTHOR_APP_APK_URL ||
    "https://zanthor-flix-server.onrender.com/downloads/zanthor-flix.apk"
  ).trim();
  const changelog = String(
    process.env.ZANTHOR_APP_CHANGELOG || "Améliorations et corrections."
  ).trim();

  if (
    !version ||
    !Number.isInteger(versionCode) ||
    versionCode < 1 ||
    !/^https:\/\//i.test(downloadUrl)
  ) {
    return res.status(503).json({
      available: false,
      error: "Mise à jour non configurée sur le serveur."
    });
  }

  return res.json({
    available: true,
    app: "ZANTHOR FLIX ULTRA",
    version,
    versionCode,
    downloadUrl,
    forceUpdate: String(process.env.ZANTHOR_FORCE_UPDATE || "true").toLowerCase() !== "false",
    changelog,
    publishedAt: process.env.ZANTHOR_APP_PUBLISHED_AT || new Date().toISOString()
  });
});

// ==========================================
// ROUTE INCONNUE
// ==========================================

app.use((req, res) => {
  res.status(404).json({
    error: "Route introuvable."
  });
});

// ==========================================
// ERREURS GENERALES
// ==========================================

app.use((error, req, res, next) => {
  console.error("Server error:", error);

  res.status(500).json({
    error: "Erreur interne du serveur."
  });
});

// ==========================================
// DEMARRAGE
// ==========================================

app.listen(PORT, "0.0.0.0", () => {
  console.log("================================");
  console.log("ZANTHOR FLIX ULTRA 4.4.0 ONLINE");
  console.log("================================");
  console.log(`Port: ${PORT}`);

  console.log("TMDB:", process.env.TMDB_TOKEN ? "READY" : "MISSING");
  console.log("Internet Archive: READY");
  console.log("Highlightly:", HIGHLIGHTLY_KEY ? "READY" : "MISSING");

  console.log(
    "Streaming Availability:",
    process.env.STREAMING_API_KEY ? "READY" : "MISSING"
  );

  console.log("Watchmode:", process.env.WATCHMODE_API_KEY ? "READY" : "MISSING");

  console.log(
    "AnimeDoc:",
    process.env.ANIMEDOC_API_KEY ? "READY" : "MISSING"
  );

  console.log("Catalogue: /api/catalog");
  console.log("Search: /api/search");
  console.log("Watchmode Search: /api/watchmode/search?q=Breaking%20Bad");
  console.log("Watchmode Sources: /api/watchmode/title/3173903/sources");
  console.log("Archive Search: /api/archive/search?q=film");
  console.log("Archive: /api/archive/TheGeneral");
  console.log("Movie Playback: /api/playback/movie/ID");
  console.log("Series Playback: /api/playback/tv/ID");
  console.log("Episode Playback: /api/playback/tv/ID/1/1");
  console.log("Sports Health: /api/sports/health");
  console.log("Sports Today: /api/sports/today");
  console.log("Sports Live: /api/sports/live");
  console.log("Anime Search: /api/animedoc/search?q=naruto");
  console.log("Anime Detail: /api/animedoc/detail");
  console.log("Anime Sources: /api/animedoc/media-sources");
  console.log("Anime Stream: /api/animedoc/stream/:token");
  console.log("AnimeDoc Test: /animedoc-test");
  console.log("================================");
  console.log("PeerTube:", PEERTUBE_URL);
  console.log("PeerTube Health: /api/peertube/health");
  console.log("PeerTube Search: /api/peertube/search?q=sintel");
  console.log("PeerTube Details: /api/peertube/details/UUID");
});
