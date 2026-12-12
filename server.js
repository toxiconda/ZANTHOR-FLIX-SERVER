
/* ==========================================
   ZANTHOR FLIX ULTRA
   TMDB + INTERNET ARCHIVE
   Node.js + Express + Render
========================================== */

import express from "express";
import cors from "cors";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({ origin: "*" }));
app.use(express.json());

const TMDB_URL = "https://api.themoviedb.org/3";
const ARCHIVE_URL = "https://archive.org";

// ==========================================
// OUTILS
// ==========================================

async function fetchJSON(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "User-Agent": "ZANTHOR-FLIX-ULTRA/1.0",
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
// CATALOGUE COMPLET
// UNE SEULE ROUTE POUR TOUTES LES CATÉGORIES
// ==========================================

app.get("/api/catalog", async (req, res) => {
  try {
    const page = getPage(req.query.page);

    const requests = await Promise.all([
      // FILMS POPULAIRES
      tmdb(`/movie/popular?language=fr-FR&page=${page}`),

      // SÉRIES POPULAIRES
      tmdb(`/tv/popular?language=fr-FR&page=${page}`),

      // ANIMÉS
      tmdb(`/discover/tv?language=fr-FR&with_genres=16&sort_by=popularity.desc&page=${page}`),

      // ACTION
      tmdb(`/discover/movie?language=fr-FR&with_genres=28&sort_by=popularity.desc&page=${page}`),

      // COMÉDIE
      tmdb(`/discover/movie?language=fr-FR&with_genres=35&sort_by=popularity.desc&page=${page}`),

      // HORREUR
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
// INTERNET ARCHIVE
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
// ROUTES PRINCIPALES
// ==========================================

app.get("/", (req, res) => {
  res.json({
    name: "ZANTHOR FLIX ULTRA",
    status: "online",
    version: "3.0.0",
    services: ["TMDB", "Internet Archive"],
    catalogue: "/api/catalog"
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    server: "ZANTHOR API",
    tmdb: Boolean(process.env.TMDB_TOKEN),
    archive: "available"
  });
});

// ==========================================
// TMDB : FILMS POPULAIRES AVEC PAGINATION
// ==========================================

app.get("/api/movies/popular", async (req, res) => {
  try {
    const page = getPage(req.query.page);

    const data = await tmdb(
      `/movie/popular?language=fr-FR&page=${page}`
    );

    res.json(data);

  } catch (error) {
    console.error("Popular movies error:", error);

    res.status(500).json({
      error: error.message
    });
  }
});

// ==========================================
// TMDB : TENDANCES
// ==========================================

app.get("/api/movies/trending", async (req, res) => {
  try {
    const data = await tmdb(
      "/trending/movie/week?language=fr-FR"
    );

    res.json(data);

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// TMDB : SERIES POPULAIRES
// ==========================================

app.get("/api/series/popular", async (req, res) => {
  try {
    const page = getPage(req.query.page);

    const data = await tmdb(
      `/tv/popular?language=fr-FR&page=${page}`
    );

    res.json(data);

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// TMDB : RECHERCHE
// ==========================================

app.get("/api/search", async (req, res) => {
  try {
    const query = req.query.q?.trim();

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
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// INTERNET ARCHIVE : RECHERCHE VIDEO
// ==========================================

app.get("/api/archive/search", async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();

    if (query.length < 2) {
      return res.status(400).json({
        error: "Entre au moins deux caractères."
      });
    }

    if (query.length > 100) {
      return res.status(400).json({
        error: "Recherche trop longue."
      });
    }

    const safeQuery = query
      .replace(/[+\-&|!(){}\[\]^"~*?:\\/]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    const searchURL = new URL(
      `${ARCHIVE_URL}/advancedsearch.php`
    );

    searchURL.searchParams.set(
      "q",
      `mediatype:movies AND title:("${safeQuery}")`
    );

    searchURL.searchParams.set(
      "fl",
      "identifier,title,description,year,licenseurl,creator"
    );

    searchURL.searchParams.set("rows", "10");
    searchURL.searchParams.set("page", "1");
    searchURL.searchParams.set("output", "json");

    const searchData = await fetchJSON(searchURL.toString());

    const docs = searchData.response?.docs || [];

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
// INTERNET ARCHIVE : DETAIL D'UNE VIDEO
// ==========================================

app.get("/api/archive/item/:identifier", async (req, res) => {
  try {
    const item = await getArchiveItem(
      req.params.identifier
    );

    if (!item) {
      return res.status(404).json({
        error: "Aucune vidéo compatible n'a été trouvée."
      });
    }

    res.json(item);

  } catch (error) {
    console.error("Archive item:", error);

    res.status(500).json({
      error: "Impossible de récupérer cette vidéo."
    });
  }
});

// ==========================================
// TMDB : BANDES-ANNONCES FILMS ET SÉRIES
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
    console.error("Erreur vidéos TMDB:", error);

    res.status(500).json({
      error: "Impossible de récupérer les bandes-annonces."
    });
  }
});

// ==========================================
// ERREURS
// ==========================================

app.use((req, res) => {
  res.status(404).json({
    error: "Route introuvable."
  });
});

// ==========================================
// DEMARRAGE
// ==========================================

app.listen(PORT, "0.0.0.0", () => {
  console.log("ZANTHOR FLIX ULTRA SERVER ONLINE");
  console.log(`Port: ${PORT}`);
  console.log("TMDB: prêt");
  console.log("Internet Archive: prêt");
  console.log("Catalogue: /api/catalog");
});
