import express from "express";
import cors from "cors";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({
  origin: "*"
}));

app.use(express.json());

const TMDB_URL = "https://api.themoviedb.org/3";

async function tmdb(endpoint) {
  if (!process.env.TMDB_TOKEN) {
    throw new Error("TMDB_TOKEN manquant");
  }

  const response = await fetch(
    `${TMDB_URL}${endpoint}`,
    {
      headers: {
        Authorization: `Bearer ${process.env.TMDB_TOKEN}`,
        accept: "application/json"
      }
    }
  );

  if (!response.ok) {
    throw new Error(`TMDB erreur: ${response.status}`);
  }

  return response.json();
}

// Accueil du serveur
app.get("/", (req, res) => {
  res.json({
    name: "ZANTHOR FLIX ULTRA",
    status: "online",
    version: "1.0.0"
  });
});

// Vérification du serveur
app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    server: "ZANTHOR API"
  });
});

// Films populaires
app.get("/api/movies/popular", async (req, res) => {
  try {
    const data = await tmdb("/movie/popular?language=fr-FR&page=1");
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Films tendance
app.get("/api/movies/trending", async (req, res) => {
  try {
    const data = await tmdb("/trending/movie/week?language=fr-FR");
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Séries populaires
app.get("/api/series/popular", async (req, res) => {
  try {
    const data = await tmdb("/tv/popular?language=fr-FR&page=1");
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Recherche de films et séries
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

app.listen(PORT, "0.0.0.0", () => {
  console.log("ZANTHOR FLIX ULTRA SERVER ONLINE");
  console.log(`Port: ${PORT}`);
});
