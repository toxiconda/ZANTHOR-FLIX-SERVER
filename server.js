
/* ==========================================
   ZANTHOR FLIX ULTRA 4.0
   TMDB + INTERNET ARCHIVE
   NODE.JS + EXPRESS + RENDER
========================================== */

import express from "express";
import cors from "cors";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "1mb" }));

const TMDB_URL = "https://api.themoviedb.org/3";
const ARCHIVE_URL = "https://archive.org";

// ==========================================
// OUTILS
// ==========================================

async function fetchJSON(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "User-Agent": "ZANTHOR-FLIX-ULTRA/4.0",
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(20000)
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
    value.includes(
      "creativecommons.org/publicdomain/zero/"
    ) ||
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

function archiveFileURL(identifier, filename) {
  return `${ARCHIVE_URL}/download/${encodeURIComponent(identifier)}/${filename
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
}

async function getArchiveItem(identifier) {
  if (!/^[a-zA-Z0-9._-]{1,150}$/.test(identifier)) {
    throw new Error("Identifiant Internet Archive invalide.");
  }

  const data = await fetchJSON(
    `${ARCHIVE_URL}/metadata/${encodeURIComponent(identifier)}`
  );

  const metadata = getMetadata(data);
  const license = metadata.licenseurl || "";

  if (!isReusableLicense(license)) {
    return null;
  }

  const video = getVideoFile(data.files || []);

  if (!video) {
    return null;
  }

  return {
    id: identifier,
    title: metadata.title || identifier,
    description: metadata.description || "",
    creator: metadata.creator || "",
    year: metadata.year || metadata.date || "",
    license,
    videoUrl: archiveFileURL(identifier, video.name),
    downloadUrl: archiveFileURL(identifier, video.name),
    sourcePage: `${ARCHIVE_URL}/details/${encodeURIComponent(identifier)}`
  };
}

// ==========================================
// INTERNET ARCHIVE - RECHERCHE
// ==========================================

async function searchArchive(title, limit = 10) {
  const safeTitle = String(title)
    .replace(/[+\-&|!(){}\[\]^"~*?:\\/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (safeTitle.length < 2) {
    return [];
  }

  const searchURL = new URL(
    `${ARCHIVE_URL}/advancedsearch.php`
  );

  searchURL.searchParams.set(
    "q",
    `mediatype:movies AND title:("${safeTitle}")`
  );

  searchURL.searchParams.set(
    "fl",
    "identifier,title,year"
  );

  searchURL.searchParams.set("rows", String(limit));
  searchURL.searchParams.set("output", "json");

  const data = await fetchJSON(searchURL.toString());

  return data.response?.docs || [];
}

// ==========================================
// ROUTE PRINCIPALE
// ==========================================

app.get("/", (req, res) => {
  res.json({
    name: "ZANTHOR FLIX ULTRA",
    status: "online",
    version: "4.0.0",
    services: [
      "TMDB",
      "Internet Archive"
    ],
    routes: {
      catalog: "/api/catalog",
      search: "/api/search?q=batman",
      archive: "/api/archive/search?q=film",
      playback: "/api/playback/movie/ID",
      health: "/api/health"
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
    version: "4.0.0",
    tmdb: Boolean(process.env.TMDB_TOKEN),
    archive: "available"
  });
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

    const [
      films,
      series,
      animes,
      action,
      comedy,
      horror
    ] = requests;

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

    const data = await tmdb(
      `/movie/popular?language=fr-FR&page=${page}`
    );

    res.json(data);

  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// ==========================================
// TENDANCES
// ==========================================

app.get("/api/movies/trending", async (req, res) => {
  try {
    const data = await tmdb(
      "/trending/movie/week?language=fr-FR"
    );

    res.json(data);

  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// ==========================================
// SERIES POPULAIRES
// ==========================================

app.get("/api/series/popular", async (req, res) => {
  try {
    const page = getPage(req.query.page);

    const data = await tmdb(
      `/tv/popular?language=fr-FR&page=${page}`
    );

    res.json(data);

  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// ==========================================
// RECHERCHE TMDB
// ==========================================

app.get("/api/search", async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();

    if (!query) {
      return res.status(400).json({
        error: "Entre un titre à rechercher."
      });
    }

    const data = await tmdb(
      `/search/multi?query=${encodeURIComponent(query)}&language=fr-FR`
    );

    res.json(data);

  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// ==========================================
// INTERNET ARCHIVE - RECHERCHE VIDEO
// ==========================================

app.get("/api/archive/search", async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();

    if (query.length < 2 || query.length > 100) {
      return res.status(400).json({
        error: "La recherche doit contenir entre 2 et 100 caractères."
      });
    }

    const docs = await searchArchive(query, 10);

    const checked = await Promise.all(
      docs.slice(0, 8).map(async item => {
        try {
          return await getArchiveItem(item.identifier);
        } catch (error) {
          console.error(
            "Archive item ignoré:",
            item.identifier,
            error.message
          );

          return null;
        }
      })
    );

    const results = checked.filter(Boolean);

    res.json({
      query,
      total: results.length,
      results
    });

  } catch (error) {
    console.error("Archive search:", error);

    res.status(500).json({
      error: "Recherche Internet Archive indisponible."
    });
  }
});

// ==========================================
// RECHERCHE TMDB - FILMS ET SERIES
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
        category: item.media_type === "movie"
          ? "films"
          : "series"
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
// PLAYBACK - FILM OU SERIE
// ==========================================

app.get("/api/playback/:type/:id", async (req, res) => {
  try {
    const { type, id } = req.params;

    if (!["movie", "tv"].includes(type)) {
      return res.status(400).json({
        available: false,
        error: "Type de contenu invalide."
      });
    }

    if (!/^\d+$/.test(id)) {
      return res.status(400).json({
        available: false,
        error: "Identifiant invalide."
      });
    }

    const details = await tmdb(
      `/${type}/${id}?language=fr-FR`
    );

    const title = details.title || details.name || "";

    if (!title) {
      return res.status(404).json({
        available: false,
        error: "Titre introuvable."
      });
    }

    const expectedTitle = normalizeTitle(title);
    const docs = await searchArchive(title, 15);

    for (const candidate of docs) {
      if (
        normalizeTitle(candidate.title || "") !==
        expectedTitle
      ) {
        continue;
      }

      const item = await getArchiveItem(
        candidate.identifier
      );

      if (!item) continue;

      return res.json({
        available: true,
        type,
        id,
        title,
        videoUrl: item.videoUrl,
        downloadUrl: item.downloadUrl,
        license: item.license,
        sourcePage: item.sourcePage
      });
    }

    return res.status(404).json({
      available: false,
      title,
      message:
        "Aucune vidéo correspondante avec une licence compatible n'a été trouvée."
    });

  } catch (error) {
    console.error("Playback error:", error);

    res.status(500).json({
      available: false,
      error: "Impossible de rechercher une vidéo.",
      details: error.message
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

    const data = await tmdb(
      `/${type}/${id}/videos?language=fr-FR`
    );

    res.json(data);

  } catch (error) {
    res.status(500).json({
      error: "Impossible de récupérer les bandes-annonces."
    });
  }
});
// ==========================================
// HIGHLIGHTLY HEALTH
// ==========================================

app.get("/api/sports/health", (req, res) => {
  res.json({
    highlightly: Boolean(process.env.HIGHLIGHTLY_API_KEY),
    status: "configured"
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
  console.log("ZANTHOR FLIX ULTRA 4.0 ONLINE");
  console.log("================================");
  console.log(`Port: ${PORT}`);
  console.log("TMDB:", process.env.TMDB_TOKEN ? "READY" : "MISSING");
  console.log("Internet Archive: READY");
  console.log("Catalogue: /api/catalog");
  console.log("Playback: /api/playback/movie/ID");
});
