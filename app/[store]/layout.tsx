import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getStore } from "@/lib/storeRegistry";
import { StoreProvider } from "@/app/components/StoreProvider";

// Stores come from the platform DB (lib/storeRegistry.ts), so the list is
// not known at build time: no generateStaticParams.

export async function generateMetadata({ params }: { params: Promise<{ store: string }> }): Promise<Metadata> {
  const { store } = await params;
  const s = await getStore(store);
  if (!s) return {};
  return {
    title: `${s.name} Dashboard`,
    description: `Shopify + Meta analytics & P&L dashboard for ${s.domain}`,
  };
}

export default async function StoreLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ store: string }>;
}) {
  const { store } = await params;
  const info = await getStore(store);
  if (!info) notFound();
  return <StoreProvider store={info}>{children}</StoreProvider>;
}
