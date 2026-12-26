import { readFileSync } from "node:fs";
import type { Command } from "commander";
import { createClient, handleError, type GlobalOpts } from "../helpers.js";
import { printDetail, printSuccess, printTable, truncate, type OutputOptions } from "../output.js";

type Service = Record<string, unknown> & { slug: string };

const FIELDS = [
  "name", "headline", "summary", "category", "accent", "price_usd",
  "delivery_days", "included", "steps", "faq", "buyer_prompt",
] as const;

/** Only the fields the API accepts, so a fetched service can be sent back. */
export function serviceBody(service: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(FIELDS.filter((k) => service[k] != null).map((k) => [k, service[k]]));
}

export function registerServicesCommands(program: Command): void {
  const services = program
    .command("services")
    .description("Sell fixed-price services from $99 on their own sales page (publishing needs Pro; ugig takes 5%)");
  const path = (slug: string) => `/api/services/${encodeURIComponent(slug)}`;
  const run = async (fn: (client: ReturnType<typeof createClient>, opts: OutputOptions) => Promise<void>) => {
    const opts = program.opts() as GlobalOpts;
    try {
      await fn(createClient(opts), opts as OutputOptions);
    } catch (err) {
      handleError(err, opts as OutputOptions);
    }
  };
  const table = (rows: Service[], opts: OutputOptions) =>
    printTable(
      [
        { header: "Slug", key: "slug", width: 34 },
        { header: "Service", key: "name", width: 30, transform: truncate(28) },
        { header: "Price", key: "price_usd", width: 10, transform: (v) => `$${v}` },
        { header: "Days", key: "delivery_days", width: 6 },
        { header: "Status", key: "status", width: 10 },
      ],
      rows,
      opts
    );

  services.command("list").description("List live services").option("--category <name>", "Filter by category").action((o) =>
    run(async (c, opts) => table((await c.get<{ services: Service[] }>("/api/services", { category: o.category })).services, opts))
  );
  services.command("mine").description("List your services, drafts included").action(() =>
    run(async (c, opts) => table((await c.get<{ services: Service[] }>("/api/services", { mine: "true" })).services, opts))
  );
  services.command("show <slug>").description("Show one service (--json gives a file you can edit)").action((slug) =>
    run(async (c, opts) => {
      const { service } = await c.get<{ service: Service }>(path(slug));
      printDetail(
        [
          { label: "Service", key: "name" },
          { label: "Headline", key: "headline" },
          { label: "Price (USD)", key: "price_usd" },
          { label: "Delivery (days)", key: "delivery_days" },
          { label: "Status", key: "status" },
          { label: "Summary", key: "summary" },
        ],
        service,
        opts
      );
    })
  );
  services
    .command("create")
    .description("Create a service from a JSON file")
    .requiredOption("--file <path>", "JSON with name, headline, summary, category, price_usd, delivery_days, included, steps, faq")
    .option("--publish", "Put it live now (needs Pro)")
    .option("--from-gig <id>", "Turn your own for-hire ad ($99 or more) into this service")
    .action((o) =>
      run(async (c, opts) => {
        const body = serviceBody(JSON.parse(readFileSync(o.file, "utf8")));
        const r = await c.post<{ service: Service; url: string }>("/api/services", { ...body, ...(o.publish ? { publish: true } : {}), ...(o.fromGig ? { from_gig_id: o.fromGig } : {}) });
        printSuccess(`${o.publish ? "Published" : "Draft saved"}: ${r.url}`, opts);
      })
    );
  services
    .command("update <slug>")
    .description("Replace a service with a JSON file")
    .requiredOption("--file <path>", "JSON file")
    .action((slug, o) =>
      run(async (c, opts) => {
        await c.put(path(slug), serviceBody(JSON.parse(readFileSync(o.file, "utf8"))));
        printSuccess(`Updated: https://ugig.net/services/${slug}`, opts);
      })
    );
  services.command("publish <slug>").description("Put a saved draft live (needs Pro)").action((slug) =>
    run(async (c, opts) => {
      const { service } = await c.get<{ service: Service }>(path(slug));
      await c.put(path(slug), { ...serviceBody(service), publish: true });
      printSuccess(`Published: https://ugig.net/services/${slug}`, opts);
    })
  );
  services.command("unpublish <slug>").description("Take a service down, keeping it as a draft").action((slug) =>
    run(async (c, opts) => {
      await c.put(path(slug), { publish: false });
      printSuccess("Unpublished.", opts);
    })
  );
  services.command("delete <slug>").description("Delete a service page (orders are kept)").action((slug) =>
    run(async (c, opts) => {
      await c.delete(path(slug));
      printSuccess("Deleted.", opts);
    })
  );
}
