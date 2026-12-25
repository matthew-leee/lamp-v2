import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Metadata } from "next";
import { requireAdmin } from "@/lib/admin-auth";
import type {
  ResearchBrand,
  ResearchDatasetPayload,
  ResearchMeta,
  ResearchSku,
  ResearchSource,
} from "@/lib/research-scoring";
import AdminResearchClient from "@/components/admin-research-client";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Market Research",
  robots: { index: false, follow: false },
};

const DATA_ROOT = path.resolve(process.cwd(), "research-data");

async function readJson<T>(filename: string): Promise<T> {
  const raw = await readFile(path.join(DATA_ROOT, filename), "utf8");
  return JSON.parse(raw) as T;
}

export default async function AdminResearchPage() {
  await requireAdmin();

  const [meta, brands, skus, sources, plan2Brands, plan2Skus, plan2Sources] =
    await Promise.all([
      readJson<ResearchMeta>("meta.json"),
      readJson<ResearchBrand[]>("plan1-brands.json"),
      readJson<ResearchSku[]>("plan1-skus.json"),
      readJson<ResearchSource[]>("plan1-sources.json"),
      readJson<ResearchBrand[]>("plan2-brands.json"),
      readJson<ResearchSku[]>("plan2-skus.json"),
      readJson<ResearchSource[]>("plan2-sources.json"),
    ]);

  const dataset: ResearchDatasetPayload = {
    meta,
    brands,
    skus,
    sources,
    plan2Brands,
    plan2Skus,
    plan2Sources,
  };

  return <AdminResearchClient dataset={dataset} />;
}
