import { CatalogProvider, CatalogSearch } from "../components/CatalogSearch";
import Catalog from "../components/Catalog";
import CatalogRuntime from "../components/CatalogRuntime";
export default function Home() {
  return (
    <CatalogProvider>
      <a className="skip" href="#catalogo">
        Ir al catálogo
      </a>
      <header className="header catalog-header">
        <a className="brand" href="/" aria-label="DCIC Flix, inicio">
          dcic<span>flix</span>
          <i></i>
        </a>
        <nav aria-label="Navegación principal">
          <a className="nav-active" href="#catalogo">
            Explorar
          </a>
          <a href="#generos">Géneros</a>
          <a href="#resenas-enviadas">Reseñas enviadas</a>
        </nav>
        <CatalogSearch />
        <label className="language-control">
          Contenido
          <select
            id="content-language"
            aria-label="Idioma del catálogo"
          >
            <option value="original">Original</option>
            <option value="es">Español (IA)</option>
          </select>
        </label>
        <label className="profile">
          <span className="avatar" aria-hidden="true">
            U
          </span>
          <span className="profile-copy">
            Tu perfil<select id="user" aria-label="Usuario activo"></select>
          </span>
        </label>
      </header>

      <div id="title-status" role="status" hidden>
        Algunos títulos siguen en su idioma original.
        {" "}<button id="retry-titles" type="button" className="text-button">Reintentar traducción</button>
      </div>
      <CatalogRuntime />
      <main>
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-copy">
            <p className="eyebrow">
              <span></span> TU PRÓXIMA GRAN HISTORIA
            </p>
            <h1 id="hero-title">
              Historias que
              <br />
              se <em>quedan.</em>
            </h1>
            <p className="hero-description">
              Clásicos que vuelven. Mundos por descubrir.
              <br />
              Un universo de cine, a tu manera.
            </p>
            <a className="primary" href="#catalogo">
              Explorar películas
            </a>
            <div className="hero-footnote">
              <span>CINE SIN ÉPOCAS</span>
              <span>HISTORIAS SIN LÍMITES</span>
            </div>
          </div>
          <div
            className="poster-wall"
            id="poster-wall"
            aria-hidden="true"
          ></div>
          <span className="hero-caption">
            UNA HISTORIA PARA CADA VERSIÓN DE VOS.
          </span>
        </section>

        <div className="content">
          <aside
            className="preparation"
            aria-label="Estado del catálogo"
            aria-live="polite"
          >
            <span className="status-symbol" aria-hidden="true">
              ◌
            </span>
            <div>
              <strong id="preparation-title">
                El catálogo ya está abierto
              </strong>
              <p id="preparation-message">
                Podés explorar películas y reseñas mientras comprobamos las
                recomendaciones.
              </p>
            </div>
            <span className="status-label" id="preparation-label">
              COMPROBANDO
            </span>
          </aside>

          <section
            id="para-vos"
            className="recommendations-section"
            aria-labelledby="recommendations-title"
          >
            <div className="section-top">
              <div>
                <p className="eyebrow">EL CINE TAMBIÉN TE ENCUENTRA</p>
                <h2 id="recommendations-title">Recomendadas para vos</h2>
              </div>
              <button id="refresh-recommendations" className="outline" disabled>
                Actualizar
              </button>
            </div>
            <p
              id="recommendations-message"
              className="recommendations-message"
              role="status"
            >
              Preparando recomendaciones…
            </p>
            <div
              id="recommendations"
              className="movie-grid"
              aria-busy="true"
            ></div>
          </section>

          <Catalog />
          <section id="resenas-enviadas" aria-labelledby="sent-reviews-title">
            <div className="section-top">
              <h2 id="sent-reviews-title">Reseñas enviadas</h2>
              <span id="sent-profile" className="catalog-count"></span>
            </div>
            <p id="sent-status" role="status"></p>
            <div id="sent-list"></div>
            <div id="sent-pages" className="pagination" hidden>
              <button id="sent-prev" className="outline">Anterior</button>
              <span id="sent-page"></span>
              <button id="sent-next" className="outline">Siguiente</button>
            </div>
            <button id="sent-retry" className="outline" hidden>Reintentar</button>
          </section>
        </div>
      </main>
      <button
        id="open-chat"
        className="chat-launcher"
        type="button"
        aria-haspopup="dialog"
      >
        Asistente cinéfilo ✧
      </button>
      <dialog id="chat-dialog" aria-labelledby="chat-title">
        <div className="chat-header">
          <div>
            <p className="eyebrow">CINE Y CONVERSACIÓN</p>
            <h2 id="chat-title">Tu asistente cinéfilo</h2>
          </div>
          <button id="close-chat" className="outline" aria-label="Cerrar chat">
            Cerrar
          </button>
        </div>
        <p id="assistant-status" className="translation-status">
          Consultando disponibilidad…
        </p>
        <div
          id="chat-log"
          className="chat-log"
          role="log"
          aria-live="polite"
          aria-label="Conversación con el asistente"
        >
          <p className="chat-turn chat-assistant">
            Podés pedirme películas del catálogo por género y época, o comparar
            títulos. Por ejemplo: “¿Qué tienen en común Inception e
            Interstellar?” o “Recomendame ciencia ficción de los años 90”.
          </p>
        </div>
        <form id="chat-form">
          <label htmlFor="chat-question" className="sr-only">
            Tu consulta sobre cine
          </label>
          <textarea
            id="chat-question"
            required
            minLength="3"
            maxLength="600"
            rows="2"
            placeholder="¿Qué película tenés ganas de descubrir?"
          ></textarea>
          <button id="chat-send" className="primary" type="submit">
            Enviar
          </button>
        </form>
      </dialog>
      <footer>
        <a className="brand" href="/">
          dcic<span>flix</span>
          <i></i>
        </a>
        <span>Hecho para quienes aman las buenas historias.</span>
        <span>DCIC · UNS · 2026</span>
      </footer>

      <dialog id="movie-dialog" aria-labelledby="detail-title">
        <button className="close" id="close-dialog" aria-label="Cerrar detalle">
          ×
        </button>
        <div id="detail"></div>
      </dialog>
    </CatalogProvider>
  );
}
