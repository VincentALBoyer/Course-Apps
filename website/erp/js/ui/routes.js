/* Route table: [path regex, view(ctx, match, query)]. First match wins. */
import { home } from "./views/home.js?v=dev";
import * as crm from "./views/crm.js?v=dev";
import * as sales from "./views/sales.js?v=dev";
import * as inv from "./views/inventory.js?v=dev";
import * as pur from "./views/purchase.js?v=dev";
import * as acc from "./views/invoicing.js?v=dev";
import * as ct from "./views/contacts.js?v=dev";
import * as pr from "./views/products.js?v=dev";
import * as an from "./views/analytics.js?v=dev";
import * as sql from "./views/sql.js?v=dev";
import * as imp from "./views/importer.js?v=dev";
import * as course from "./views/course.js?v=dev";

export const ROUTES = [
  [/^\/$/, home],
  [/^\/crm$/, crm.pipeline],
  [/^\/crm\/list$/, crm.oppList],
  [/^\/crm\/customers$/, crm.customers],
  [/^\/crm\/dashboard$/, crm.dashboard],
  [/^\/crm\/opportunity\/(\d+)$/, crm.oppForm],
  [/^\/sales$/, sales.salesList],
  [/^\/sales\/dashboard$/, sales.salesDashboard],
  [/^\/sales\/order\/(\d+)$/, sales.orderForm],
  [/^\/inventory$/, inv.overview],
  [/^\/inventory\/transfers$/, inv.transfers],
  [/^\/inventory\/picking\/(\d+)$/, inv.pickingForm],
  [/^\/inventory\/replenishment$/, inv.replenishment],
  [/^\/inventory\/count$/, inv.count],
  [/^\/inventory\/rules$/, inv.rules],
  [/^\/inventory\/dashboard$/, inv.invDashboard],
  [/^\/purchase$/, pur.poList],
  [/^\/purchase\/order\/(\d+)$/, pur.poForm],
  [/^\/purchase\/vendors$/, pur.vendors],
  [/^\/purchase\/prices$/, pur.prices],
  [/^\/purchase\/compare$/, pur.compare],
  [/^\/purchase\/kraljic$/, pur.kraljic],
  [/^\/purchase\/scorecard$/, pur.scorecard],
  [/^\/purchase\/dashboard$/, pur.purchaseDashboard],
  [/^\/invoicing$/, (ctx) => acc.invoiceList(ctx, "out")],
  [/^\/invoicing\/bills$/, (ctx) => acc.invoiceList(ctx, "in")],
  [/^\/invoicing\/invoice\/(\d+)$/, acc.invoiceForm],
  [/^\/invoicing\/payments$/, acc.payments],
  [/^\/invoicing\/match$/, acc.matchOverview],
  [/^\/contacts$/, ct.contactList],
  [/^\/contacts\/new$/, ct.contactNew],
  [/^\/contacts\/(\d+)$/, ct.contactForm],
  [/^\/products$/, pr.productList],
  [/^\/products\/quality$/, pr.quality],
  [/^\/products\/(\d+)$/, pr.productForm],
  [/^\/kpi$/, an.kpiPanel],
  [/^\/reports$/, an.reports],
  [/^\/reports\/export$/, an.exportsPage],
  [/^\/flow$/, an.flow],
  [/^\/sql$/, sql.console_],
  [/^\/sql\/tables(?:\/([a-z_]+))?$/, sql.tables],
  [/^\/import(?:\/workbooks)?$/, imp.importHub],
  [/^\/import\/history$/, imp.importHistory],
  [/^\/import\/([a-z_]+)$/, imp.importEntity],
  [/^\/labs$/, course.labsPage],
  [/^\/incidents$/, course.incidents],
  [/^\/deliverable$/, course.deliverablePage],
  [/^\/deliverable\/decisions$/, course.decisions],
  [/^\/hood$/, course.hoodAcid],
  [/^\/hood\/chain$/, course.hoodChain],
  [/^\/hood\/edi$/, course.hoodEdi],
  [/^\/settings$/, course.settings],
];
