import { chatGPTSignInPath, getChatGPTUser } from "./chatgpt-auth";
import { ProductWorkspace } from "./product-workspace";

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await getChatGPTUser();
  if (!user) {
    return (
      <main className="signed-out">
        <h1>Product Database (IT)</h1>
        <p>Sign in to import and view repair, sales, and replacement records.</p>
        <a className="button primary" href={chatGPTSignInPath("/")} target="_top">
          Sign in with ChatGPT
        </a>
      </main>
    );
  }
  return <ProductWorkspace />;
}
