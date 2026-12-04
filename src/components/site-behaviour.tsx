"use client";

import { useEffect } from "react";
import { buttonVariants } from "@/components/ui/button";
import { afterHero, heroDone } from "@/lib/preload";
import { createSite } from "@/lib/site";

let booted = false; // effects run twice in development: the page is wired once

// Renders nothing. The page is complete as server HTML; this adds navigation, motion and the 3D scenes
// to it, loading each heavy library in its own chunk only when it is needed.
export function SiteBehaviour() {
  useEffect(() => {
    if (booted) return;
    booted = true;
    const root = document.documentElement;
    const site = createSite();
    site.nav();
    const warmDogs = site.dogs();
    afterHero.then(() => warmDogs?.());
    site.spotlight();
    site.puzzle().finally(heroDone); // three.js, for the hero; then the models download in the background
    site.diagrams(buttonVariants({ variant: "outline" })); // waits until a diagram nears the screen
    if (site.reduced) return;
    Promise.all([import("gsap"), import("gsap/ScrollTrigger"), import("lenis")])
      .then(([{ gsap }, { ScrollTrigger }, { default: Lenis }]) => site.motion(gsap, ScrollTrigger, Lenis))
      .catch(() => root.classList.remove("motion")); // no motion layer: show everything as it is
  }, []);
  return null;
}
