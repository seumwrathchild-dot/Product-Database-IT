import { workbookApi } from "../../../lib/workbook-api";

export const dynamic = "force-dynamic";
const api = workbookApi("repair");
export const GET = api.GET;
export const POST = api.POST;
