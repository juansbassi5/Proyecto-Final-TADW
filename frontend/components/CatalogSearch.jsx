"use client";
import { createContext, useContext, useState } from "react";

export const initial = { page: 1, search: "", genre: "" };
const CatalogContext = createContext(null);
export function CatalogProvider({ children }) {
  const [query, setQuery] = useState(initial);
  const [draft, setDraft] = useState("");
  return (
    <CatalogContext.Provider value={{ query, setQuery, draft, setDraft }}>
      {children}
    </CatalogContext.Provider>
  );
}
export function useCatalogSearch() {
  return useContext(CatalogContext);
}
export function CatalogSearch() {
  const { setQuery, draft, setDraft } = useCatalogSearch();
  function submit(event) {
    event.preventDefault();
    setQuery((previous) => ({ ...previous, page: 1, search: draft.trim() }));
    document
      .getElementById("results-label")
      ?.scrollIntoView({ block: "start" });
  }
  return (
    <form
      id="filters"
      role="search"
      className="header-search"
      onSubmit={submit}
    >
      {" "}
      <label className="search-field">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="m16 16 5 5" />
        </svg>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          id="busqueda"
          type="search"
          name="search"
          placeholder="Buscar por título"
          maxLength="120"
          autoComplete="off"
          aria-label="Buscar por título"
        />
      </label>
      <button className="primary" type="submit">
        Buscar
      </button>
    </form>
  );
}
