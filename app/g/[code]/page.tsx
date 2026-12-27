import type { Metadata } from "next";
import { connection } from "next/server";
import GuestTab from "../../ui/GuestTab";

export const metadata: Metadata = { title: "Add your dish · Twiggy group order", robots: { index: false } };

export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  await connection();
  return <GuestTab code={(await params).code} />;
}
