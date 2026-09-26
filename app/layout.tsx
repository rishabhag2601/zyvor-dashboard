import type { Metadata, Viewport } from "next";
import { Archivo, Geist_Mono, Inter, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";
import Sidebar from "./components/Sidebar";
import ChatBot from "./components/ChatBot";
import MainFrame from "./components/MainFrame";
import PwaRegister from "./components/PwaRegister";

// UI text in Inter (tabular figures on for money/counts, see globals.css);
// headings and KPI numbers in Plus Jakarta Sans. Redesign 2026-09-25.
const inter = Inter({ variable: "--font-sans", subsets: ["latin"] });
const jakarta = Plus_Jakarta_Sans({ variable: "--font-display", subsets: ["latin"], weight: ["500", "600", "700", "800"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });
// Zyvor "Forged" theme (2026-09-26): headings and KPI numbers in Archivo, a
// tight industrial grotesque (see the Forged block in globals.css).
const archivo = Archivo({ variable: "--font-forged", subsets: ["latin"], weight: ["500", "600", "700", "800"] });

export const metadata: Metadata = {
  title: "Towish Dashboard",
  description: "Shopify + Meta + BigShip analytics & P&L dashboard for ToWish.in",
  manifest: "/manifest.json",
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Towish Dashboard",
  },
  other: {
    // Next's appleWebApp.capable only emits the unprefixed
    // "mobile-web-app-capable" tag; older iOS Safari only honors the
    // apple-prefixed one, so it's added explicitly here.
    "apple-mobile-web-app-capable": "yes",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0b2a4f",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${jakarta.variable} ${geistMono.variable} ${archivo.variable}`}>
      <body style={{ background: "var(--bg-primary)", color: "var(--text-primary)", minHeight: "100vh", display: "flex" }}>
        <PwaRegister />
        <Sidebar />
        <MainFrame>{children}</MainFrame>
        <ChatBot />
      </body>
    </html>
  );
}
