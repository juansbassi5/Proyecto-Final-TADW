"use client";
import { useEffect, useState } from "react";
import MovieCard from "./MovieCard";
import { useCatalogSearch, initial } from "./CatalogSearch";
const names = {
  Action: "Acción",
  Adventure: "Aventura",
  Comedy: "Comedia",
  Drama: "Drama",
  Horror: "Terror",
  "Sci-Fi": "Ciencia ficción",
  Romance: "Romance",
  Thriller: "Suspenso",
};

export default function Catalog() {
  const { query, setQuery, setDraft } = useCatalogSearch();
  const [genres, setGenres] = useState(Object.keys(names));
  const [data, setData] = useState(null),
    [error, setError] = useState("");
  const loading = !data && !error;
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/genres", { signal: controller.signal })
      .then(async (r) => {
        if (r.ok) {
          const result = await r.json();
          if (!controller.signal.aborted) setGenres(result.items);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      page: String(query.page),
      limit: "24",
    });
    if (query.search) params.set("search", query.search);
    if (query.genre) params.set("genre", query.genre);
    setData(null);
    setError("");
    async function load() {
      try {
        const response = await fetch("/api/movies?" + params, {
          signal: controller.signal,
        });
        const result = await response.json();
        if (!response.ok)
          throw new Error(result.error || "No pudimos cargar el catálogo.");
        if (!controller.signal.aborted) setData(result);
      } catch (e) {
        if (!controller.signal.aborted)
          setError(e.message + " Podés volver a intentarlo con Buscar.");
      }
    }
    load();
    return () => controller.abort();
  }, [query]);
  function filterGenre(genre) {
    setDraft(query.search);
    setQuery({ ...query, genre, page: 1 });
  }
  function turn(step) {
    setQuery({ ...query, page: query.page + step });
    document.getElementById("catalogo").scrollIntoView({ behavior: "smooth" });
  }
  return (
    <section id="catalogo" aria-labelledby="catalog-title">
      <div className="section-top">
        <div>
          <p className="eyebrow">ENCONTRÁ TU PRÓXIMA FAVORITA</p>
          <h2 id="catalog-title">Todo un mundo por descubrir</h2>
        </div>
        <span id="total" className="catalog-count">
          {data && data.pagination.total.toLocaleString("es-AR") + " películas"}
        </span>
      </div>
      <div className="filters">
        <label className="genre-label">
          <span className="sr-only">Filtrar por género</span>
          <select
            value={query.genre}
            onChange={(e) => filterGenre(e.target.value)}
            id="genre"
            name="genre"
            aria-label="Filtrar por género"
          >
            <option value="">Todos los géneros</option>
            {genres.map((g) => (
              <option key={g} value={g}>
                {names[g] || g}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div id="generos" className="genre-chips" aria-label="Géneros destacados">
        {Object.entries({ "": "Todo", ...names }).map(([g, label]) => (
          <button
            key={g}
            className={"chip" + (g === query.genre ? " active" : "")}
            aria-pressed={g === query.genre}
            onClick={() => filterGenre(g)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="results-top">
        <span id="results-label">
          {query.search
            ? `Resultados para “${query.search}”`
            : query.genre || "Todas las películas"}
        </span>
        <button
          id="clear"
          className="text-button"
          hidden={!query.search && !query.genre}
          onClick={() => {
            setDraft("");
            setQuery({ ...initial });
          }}
        >
          Limpiar filtros
        </button>
      </div>
      <div id="catalog-message" role="status" aria-live="polite">
        {error ||
          (data && !data.items.length
            ? "No encontramos películas. Probá otro título o cambiá el género."
            : "")}
      </div>
      <div id="movies" className="movie-grid" aria-busy={loading}>
        {loading
          ? Array.from({ length: 12 }, (_, i) => (
              <div key={i} className="skeleton" aria-hidden="true">
                <div className="poster" />
                <div className="skeleton-line" />
              </div>
            ))
          : data?.items.map((movie) => (
              <MovieCard key={movie._id} movie={movie} />
            ))}
      </div>
      <div className="pagination">
        <button
          id="previous"
          className="outline"
          disabled={!data || query.page <= 1}
          onClick={() => turn(-1)}
        >
          Anterior
        </button>
        <span id="page-label" aria-live="polite">
          {loading
            ? "Cargando…"
            : data?.pagination.pages
              ? `Página ${query.page} de ${data.pagination.pages}`
              : error
                ? ""
                : "Sin resultados"}
        </span>
        <button
          id="next"
          className="outline"
          disabled={!data || query.page >= data.pagination.pages}
          onClick={() => turn(1)}
        >
          Siguiente
        </button>
      </div>
    </section>
  );
}
