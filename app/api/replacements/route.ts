import { workbookApi } from "../../../lib/workbook-api";

export const dynamic = "force-dynamic";
const api = workbookApi("replacement");
export const GET = api.GET;
export const POST = api.POST;
