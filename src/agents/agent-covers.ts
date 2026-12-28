import type { AgentColor } from "./agent-data.js";

/** Built-in cover art by topic. Each id names a file in ui/src/covers and is saved with the agent, so do not rename one. */
export const COVER_TOPICS = {
  mountains: [
    "summit-observatory", "glacier-passage", "mountain-railway", "lakeside-boathouse", "radio-telescopes",
    "gorge-crossing", "snowbound-village", "eagle-flight", "chairlift-by-moonlight", "mirror-lake",
  ],
  forest: [
    "forest-viaduct", "sequoia-trail", "fern-falls", "fire-lookout", "island-canoe",
    "watermill", "treehouse", "woodland-stag", "covered-bridge", "forest-ruins",
  ],
  coast: [
    "lighthouse-point", "tall-ship", "whale-waters", "puffin-rocks", "fishing-village",
    "sea-arch", "island-sailboats", "seaside-pier", "salt-marsh", "tidal-castle",
  ],
  desert: [
    "canyon-sunrise", "balloon-valley", "dune-caravan", "saguaro-country", "sandstone-arch",
    "cliff-dwellings", "palm-oasis", "desert-express", "salt-flats", "slot-canyon",
  ],
  oldTowns: [
    "hilltop-castle", "canal-city", "clock-tower", "vineyard-villa", "coastal-temple",
    "river-crossing", "walled-town", "university-courtyard", "gothic-cathedral", "amphitheater",
  ],
  gardens: [
    "spring-pagoda", "bamboo-lanterns", "rice-terraces", "garden-bridge", "mountain-wall",
    "plum-blossom-cottages", "karst-river", "water-gates", "wetland-cranes", "tea-fields",
  ],
  space: [
    "northern-lights", "ringed-planet", "liftoff", "meteor-shower", "earthrise",
    "orbital-station", "comet-over-stones", "lunar-city", "solar-eclipse", "spiral-galaxy",
  ],
  tropics: [
    "rainforest-falls", "island-canoe-landing", "turtle-reef", "jungle-pyramid", "mangrove-lagoon",
    "banyan-ruins", "giant-lily-pads", "orchid-valley", "volcanic-island", "lagoon-huts",
  ],
  countryside: [
    "tulip-windmill", "rolling-farmland", "sunflower-fields", "lone-oak", "prairie-horses",
    "lavender-abbey", "wheat-harvest", "apple-orchard", "hillside-flock", "wildflower-apiary",
  ],
  industry: [
    "harbor-bridge", "airship-skyline", "elevated-railway", "brick-factory", "glass-conservatory",
    "cargo-port", "grand-station", "coastal-turbines", "mountain-reservoir", "valley-biplane",
  ],
  math: [
    "compass-construction", "platonic-solids", "sine-waves", "golden-spiral", "counting-beads",
    "mobius-strip", "conic-sections", "sierpinski-triangle", "probability", "fractal-coast",
  ],
  school: [
    "school-bell", "classroom", "library-ladders", "science-lab", "art-class",
    "school-bus", "graduation", "geography", "music-room", "recess",
  ],
  office: [
    "corner-office", "boardroom", "paper-trail", "project-planning", "team-meeting",
    "filing-room", "market-report", "coffee-break", "reception", "shared-studio",
  ],
  coding: [
    "terminal-session", "version-control", "debugging", "night-shift", "code-brackets",
    "data-structures", "mechanical-keys", "web-development", "algorithm-flow", "cloud-deployment",
  ],
  ai: [
    "neural-network", "machine-mind", "computer-vision", "robot-artist", "language-model",
    "human-collaboration", "learning-maze", "voice-recognition", "synthetic-botanist", "generative-forms",
  ],
  technology: [
    "microprocessor", "satellite-link", "fiber-optics", "data-center", "precision-robotics",
    "drone-mapping", "additive-manufacturing", "virtual-reality", "clean-energy", "space-telescope",
  ],
} as const;

export type CoverTopic = keyof typeof COVER_TOPICS;
export type CoverId = typeof COVER_TOPICS[CoverTopic][number];
/** An empty cover follows the agent's color. */
export type AgentCover = CoverId | "";
export const AGENT_COVERS: readonly AgentCover[] = ["", ...Object.values(COVER_TOPICS).flat()];

const COLOR_COVERS: Record<AgentColor, CoverId> = {
  blue: "summit-observatory", green: "forest-viaduct", violet: "lighthouse-point",
  orange: "canyon-sunrise", teal: "rainforest-falls", burgundy: "hilltop-castle",
};

export function coverFor(identity: { color: AgentColor; cover: AgentCover }): CoverId {
  return identity.cover || COLOR_COVERS[identity.color];
}

export function coverLabel(id: CoverId): string {
  const words = id.replaceAll("-", " ");
  return words[0].toUpperCase() + words.slice(1);
}
