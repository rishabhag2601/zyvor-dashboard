"use client";
import { usePathname } from "next/navigation";
import { getCourierProviderName } from "@/lib/courierProvider";

// Courier aggregator name for the store in the URL (/[store]/...).
export function useCourierProvider(): string {
  return getCourierProviderName(usePathname().split("/")[1]);
}
