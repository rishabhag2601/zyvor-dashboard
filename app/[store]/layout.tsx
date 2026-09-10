import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { STORES, isStoreId } from "@/lib/stores";

export function generateStaticParams() {
  return Object.keys(STORES).map((store) => ({ store }));
}

export async function generateMetadata({ params }: { params: Promise<{ store: string }> }): Promise<Metadata> {
  const { store } = await params;
  if (!isStoreId(store)) return {};
  const s = STORES[store];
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
  if (!isStoreId(store)) notFound();
  return <>{children}</>;
}
