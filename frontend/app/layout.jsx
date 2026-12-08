import "./styles.css";

export const metadata = {
  title: "DCIC Flix · Historias que se quedan",
  description:
    "Explorá el universo del cine en DCIC Flix. Películas, historias y opiniones de la comunidad.",
};
export const viewport = { themeColor: "#08080c" };

export default function RootLayout({ children }) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
