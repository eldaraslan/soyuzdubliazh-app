import { useEffect } from "react";
import { createFileRoute } from "@tanstack/react-router";
import promoHtml from "../../public/promo.html?raw";

export const Route = createFileRoute("/")({ component: Home });

function splitPromo(html: string) {
  const style = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";
  const body = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? "";
  const script = body.match(/<script[^>]*>([\s\S]*?)<\/script>/i)?.[1] ?? "";
  const markup = body.replace(/<script[\s\S]*<\/script>/i, "");
  return { style, markup, script };
}

const promo = splitPromo(promoHtml);

function Home() {
  useEffect(() => {
    if (!promo.script) return;
    const prev = document.getElementById("sd-promo-boot");
    if (prev && prev.textContent === promo.script) return;
    if (prev) prev.remove();
    const node = document.createElement("script");
    node.id = "sd-promo-boot";
    node.textContent = promo.script;
    document.body.appendChild(node);
  }, [promo.script]);

  return (
    <>
      <style suppressHydrationWarning dangerouslySetInnerHTML={{ __html: promo.style }} />
      <div suppressHydrationWarning dangerouslySetInnerHTML={{ __html: promo.markup }} />
    </>
  );
}
