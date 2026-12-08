"use client";
import { useState } from "react";

export default function MovieCard({ movie }) {
  const [failed, setFailed] = useState(false);
  const title = movie.title?.trim() || "Sin título";
  const raw = movie.imdb?.rating;
  const score = Number(raw);
  return (
    <button
      type="button"
      className="movie-card"
      onClick={async () => {
        const { openMovie } = await import("../lib/catalog");
        openMovie(movie._id);
      }}
    >
      <div className="poster">
        <span aria-hidden="true" className="poster-fallback" data-movie-title={movie.title?.trim()}>{title}</span>
        {!failed && /^https?:\/\//i.test(movie.poster) && (
          <img
            src={movie.poster}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
          />
        )}
        {raw != null && raw !== "" && score >= 0 && score <= 10 && (
          <span className="rating">★ {score.toFixed(1)}</span>
        )}
      </div>
      <h3 data-movie-title={movie.title?.trim()}>{title}</h3>
      <p className="movie-meta">
        {movie.year}{movie.year && movie.genres?.[0] ? " · " : ""}
        <span data-genre={movie.genres?.[0]}>{movie.genres?.[0]}</span>
      </p>
    </button>
  );
}
