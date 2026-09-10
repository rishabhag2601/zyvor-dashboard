import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import Sidebar from "./components/Sidebar";
import ChatBot from "./components/ChatBot";
import MainFrame from "./components/MainFrame";
import PwaRegister from "./components/PwaRegister";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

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
  themeColor: "#4f46e5",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`}>
      <body style={{ background: "#f8f9fb", color: "#1e293b", minHeight: "100vh", display: "flex" }}>
        <PwaRegister />
        <Sidebar />
        <MainFrame>{children}</MainFrame>
        <ChatBot />
      </body>
    </html>
  );
}
