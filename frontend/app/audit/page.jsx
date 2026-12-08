import AuditRuntime from "./AuditRuntime";
import "./audit.css";
export const metadata = {
  title: "Auditoría · DCIC Flix",
  robots: { index: false, follow: false },
};
export default function Audit() {
  return (
    <>
      <AuditRuntime />
      <header className="header">
        <label className="language-control">Idioma
          <select id="audit-language" aria-label="Idioma de la interfaz">
            <option value="original">English</option>
            <option value="es">Español</option>
          </select>
        </label>
        <a className="brand" href="/" aria-label="Volver al catálogo">
          dcic<span>flix</span>
          <i></i>
        </a>
        <span className="audit-header-label">CALIDAD DEL CATÁLOGO</span>
        <a className="outline" href="/">
          Volver al catálogo
        </a>
      </header>
      <main className="audit-main">
        <div className="audit-heading">
          <div>
            <p className="eyebrow">EVIDENCIA · TRAZABILIDAD · INTEGRIDAD</p>
            <h1>
              Detrás de cada historia,
              <br />
              <em>datos que podés revisar.</em>
            </h1>
            <p className="audit-intro">
              Auditoría de limpieza e inferencias. Cada cambio conserva su
              origen y su motivo.
            </p>
          </div>
          <button className="outline" id="refresh">
            Actualizar datos
          </button>
        </div>
        <p id="audit-error" role="alert"></p>
        <div className="stage-grid" id="stages" aria-live="polite">
          Consultando estado del sistema…
        </div>
        <section
          className="stat-grid"
          id="stats"
          aria-label="Métricas principales"
        ></section>
        <div className="audit-meta">
          <span id="catalog-counts"></span>
          <span id="updated"></span>
        </div>
        <section className="audit-section" aria-labelledby="metrics-title">
          <div className="section-top">
            <div>
              <p className="eyebrow">PANORAMA GENERAL</p>
              <h2 id="metrics-title">Anomalías y correcciones</h2>
            </div>
          </div>
          <p className="explanation">
            Los números cuentan operaciones por regla. Un documento puede
            aparecer en varias reglas, incluso antes de ser deduplicado. Los
            pendientes de escritura no equivalen a ratings pendientes de
            inferencia.
          </p>
          <div className="metrics-grid" id="metrics"></div>
        </section>
        <section
          className="audit-section"
          id="registros"
          aria-labelledby="records-title"
        >
          <div className="section-top">
            <div>
              <p className="eyebrow">INSPECCIÓN DE EVIDENCIA</p>
              <h2 id="records-title">Registro de cambios</h2>
            </div>
            <span id="record-count" className="catalog-count"></span>
          </div>
          <form id="audit-filters" className="audit-filters">
            <label>
              Regla
              <select id="rule">
                <option value="">Todas las reglas</option>
              </select>
            </label>
            <label>
              Colección
              <select id="collection">
                <option value="">Todas</option>
                <option value="movies">Películas</option>
                <option value="reviews">Reseñas</option>
              </select>
            </label>
            <label>
              Estado
              <select id="status">
                <option value="">Todos</option>
                <option value="applied">Aplicado</option>
                <option value="pending">Escritura pendiente</option>
              </select>
            </label>
            <label className="id-filter">
              ID del documento
              <input
                id="document-id"
                maxLength="24"
                placeholder="24 caracteres hexadecimales"
                autoComplete="off"
              />
            </label>
            <button className="primary" type="submit">
              Filtrar
            </button>
            <button className="outline" id="reset" type="button">
              Limpiar
            </button>
          </form>
          <p id="records-message" role="status" aria-live="polite"></p>
          <div id="records" aria-busy="true"></div>
          <div className="pagination">
            <button className="outline" id="prev" disabled>
              Anterior
            </button>
            <span id="record-page" aria-live="polite"></span>
            <button className="outline" id="next" disabled>
              Siguiente
            </button>
          </div>
        </section>
        <section className="audit-section" aria-labelledby="findings-title">
          <div className="section-top">
            <div>
              <p className="eyebrow">LA INCERTIDUMBRE TAMBIÉN SE REGISTRA</p>
              <h2 id="findings-title">Identidades en revisión</h2>
            </div>
            <span id="finding-count" className="catalog-count"></span>
          </div>
          <p className="explanation">
            Estas películas comparten IMDb, pero presentan diferencias de
            identidad o duración. Se conservan para revisión: no se contabilizan
            como duplicados corregidos.
          </p>
          <div id="findings"></div>
          <div className="pagination">
            <button className="outline" id="finding-prev" disabled>
              Anterior
            </button>
            <span id="finding-page"></span>
            <button className="outline" id="finding-next" disabled>
              Siguiente
            </button>
          </div>
        </section>
        <p className="audit-note">
          Esta vista es de solo lectura. Los ratings inferidos son estimaciones
          del modelo, no votos originales. La ruta no aparece en la navegación
          pública; no constituye una barrera de autenticación.
        </p>
      </main>
    </>
  );
}
