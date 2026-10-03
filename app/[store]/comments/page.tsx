import { redirect } from "next/navigation";

// Ad Comments moved into Customer Support (2026-10-03).
export default async function CommentsRedirect({ params }: { params: Promise<{ store: string }> }) {
  const { store } = await params;
  redirect(`/${store}/support?tab=comments`);
}
