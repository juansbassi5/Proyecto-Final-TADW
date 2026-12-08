"use client";
import { useEffect, useState } from "react";
import MovieCard from "./MovieCard";
import { useCatalogSearch, initial } from "./CatalogSearch";
import { genreNames } from "../lib/genres";
const featuredGenres = ["Action", "Adventure", "Comedy", "Drama", "Horror", "Sci-Fi", "Romance", "Thriller"];

export default function Catalog() {
  const { query, setQuery, setDraft } = useCatalogSearch();
  const [genres, setGenres] = useState(featuredGenres);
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
  function goToPage(page) {
    if (!data || !Number.isInteger(page) || page < 1 || page > data.pagination.pages || page === query.page) return;
    setQuery({ ...query, page });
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
              <option key={g} value={g} data-genre={g}>
                {genreNames[g] || g}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div id="generos" className="genre-chips" aria-label="Géneros destacados">
        {["", ...featuredGenres].map((g) => (
          <button
            key={g}
            className={"chip" + (g === query.genre ? " active" : "")}
            aria-pressed={g === query.genre}
            onClick={() => filterGenre(g)}
          >
            <span data-genre={g}>{genreNames[g] || "Todo"}</span>
          </button>
        ))}
      </div>
      <div className="results-top">
        <span id="results-label">
          {query.search
            ? `Resultados para “${query.search}”`
            : query.genre ? <span data-genre={query.genre}>{query.genre}</span> : "Todas las películas"}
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
      <div className="pagination catalog-pagination">
        <button
          id="previous"
          className="outline"
          disabled={!data || query.page <= 1}
          onClick={() => goToPage(query.page - 1)}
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
          onClick={() => goToPage(query.page + 1)}
        >
          Siguiente
        </button>
        {data?.pagination.pages > 1 && (
          <form className="page-jump" onSubmit={(event) => {
            event.preventDefault();
            goToPage(event.currentTarget.elements.page.valueAsNumber);
          }}>
            <label htmlFor="jump-page">Ir a página</label>
            <input id="jump-page" name="page" type="number" inputMode="numeric"
              min={1} max={data.pagination.pages} step={1} required
              defaultValue={query.page} key={query.page}
              onFocus={(event) => event.target.select()} />
            <button className="outline" type="submit">Ir</button>
          </form>
        )}
      </div>
    </section>
  );
}
