export type PromptTheme = "devotional" | "love" | "calm" | "cosmic" | "happiness" | "vastu" | "pair";
export type TowishPromptTheme = "modern" | "ethnic" | "boho" | "festive" | "outdoor" | "romantic" | "placement" | "pair";

export const TOWISH_THEMES: Record<TowishPromptTheme, { label: string; emoji: string; description: string; scenes: string; tone: string }> = {
  modern: {
    label: "Modern Minimal",
    emoji: "🤍",
    description: "Clean whites, contemporary, Scandi-Indian",
    scenes: "clean white-walled modern Indian living rooms, minimalist styled interiors with neutral tones, marble floor flat-lays, sleek contemporary coffee table setups, Scandi-Indian fusion home studio sweeps, light grey and off-white backdrops, polished concrete or terrazzo surfaces, large-window natural daylight interiors",
    tone: "clean, modern, aspirational, contemporary, minimal",
  },
  ethnic: {
    label: "Ethnic Warmth",
    emoji: "🏮",
    description: "Rajasthani, Mughal, artisan, earthy tones",
    scenes: "warm terracotta and earthy-toned Indian living rooms, Rajasthani-inspired haveli style setups, jute and handloom textile flat-lays, richly carved wooden furniture corners, woven dhurrie and kilim rug arrangements, mustard and saffron toned interiors, artisan craft-market style flat-lays, vintage Indian courtyard home setups",
    tone: "warm, ethnic, artisan, vibrant, culturally rich",
  },
  boho: {
    label: "Boho Eclectic",
    emoji: "🌿",
    description: "Bohemian, plants, layered textures, rattan",
    scenes: "boho-eclectic living corners with layered rugs and indoor plants, macramé wall hangings and rattan furniture setups, plant-filled sunlit indoor terraces, eclectic mix of textures and global prints on wooden floors, wicker basket and dried flower flat-lays, arched doorway and vintage tile backgrounds, lush indoor jungle shelf arrangements",
    tone: "eclectic, free-spirited, earthy, lush, artisanal",
  },
  festive: {
    label: "Festive & Gifting",
    emoji: "🎁",
    description: "Diwali, gifting, celebration, warm glow",
    scenes: "festive Diwali home setups with diyas and fairy lights, elegant gift packaging arrangements with tissue and ribbon, celebration table spreads with marigold and rose petals, warm golden-glow party lighting on wooden surfaces, festival-ready living room decor with rangoli and flowers, premium gift box flat-lays on velvet, occasion gifting vignettes with amber-toned candlelight",
    tone: "festive, celebratory, gifting, warm, joyful",
  },
  outdoor: {
    label: "Outdoor & Balcony",
    emoji: "☀️",
    description: "Balcony, garden, terrace, sunlit natural",
    scenes: "sunlit Indian apartment balconies with potted plants and wrought-iron furniture, outdoor garden seating areas with warm afternoon light, rooftop terrace setups with city skyline backdrop, stone garden pathways with dappled sunlight, wooden deck arrangements with green tropical foliage, open courtyard patio with natural daylight and terracotta pots, poolside outdoor lifestyle setups",
    tone: "fresh, outdoor, airy, lifestyle, natural",
  },
  romantic: {
    label: "Couple & Romance",
    emoji: "💑",
    description: "Anniversary gifts, romantic, intimate",
    scenes: "romantic bedroom corner setups with fairy lights and rose petals, couple gifting flat-lays on soft beige linen, intimate dining table for two with candles and flowers, warm golden-hour light on a cozy bedroom windowsill, anniversary celebration table with fresh flowers, soft blush-toned living room arrangements with scatter cushions, pastel morning light on clean white home surfaces",
    tone: "romantic, warm, intimate, celebratory, loving",
  },
  placement: {
    label: "Placement & Use",
    emoji: "🛋️",
    description: "Ottoman use cases: beside sofa, corners, bedside, extra seating",
    scenes: "ottoman placed beside a plush sofa in a modern Indian living room as a footrest, pouf used as extra seating next to a coffee table during a casual gathering, ottoman styled in an empty room corner with a floor lamp and indoor plant, pouf as a bedside table with a book and morning tea in a contemporary bedroom, ottoman at the foot of a neatly made bed in a modern master bedroom, person comfortably resting feet on an ottoman while seated on a sofa, pouf tucked under a console table and pulled out for use, ottoman as a low side table holding a tray with coffee and decor in a stylish apartment",
    tone: "practical, aspirational, modern, functional, lived-in",
  },
  pair: {
    label: "Pair & Set",
    emoji: "👯",
    description: "Both uploaded products styled together as a matching pair",
    scenes: "a matching pair of ottomans flanking either side of a plush sofa in a modern Indian living room, both poufs placed side by side at the foot of a neatly made bed, the pair arranged symmetrically around a round coffee table as a coordinated seating set, both products in a cozy reading corner with a floor lamp between them, the two pieces styled together on a large woven rug in front of a feature wall, both poufs pulled up to a low breakfast table for casual seating, the pair arranged beside a sunlit window seat with morning light, both products displayed together in an entryway as a welcoming set",
    tone: "coordinated, symmetrical, premium set-styling, harmonious, aspirational",
  },
};

// ---- zyvor.fashion ----
export type ZyvorGender = "male" | "female";
export type ZyvorCategory = "bracelet" | "pendant" | "ring" | "earrings";
export type ZyvorTheme = "editorial" | "minimal" | "streetwear" | "gifting" | "lifestyle" | "lookbook";

export const ZYVOR_CATEGORIES: Record<ZyvorCategory, { label: string; emoji: string; available: boolean }> = {
  bracelet: { label: "Bracelet",         emoji: "⌚", available: true },
  pendant:  { label: "Pendant Necklace", emoji: "📿", available: true },
  ring:     { label: "Ring",             emoji: "💍", available: true },
  earrings: { label: "Earrings",         emoji: "✨", available: true },
};

export const ZYVOR_THEMES: Record<ZyvorTheme, { label: string; emoji: string; description: string; scenery: string }> = {
  editorial: {
    label: "Dark Editorial",
    emoji: "🖤",
    description: "Moody studio, dark contrast, fashion magazine",
    scenery: "dark moody studio backgrounds, dramatic side lighting with deep shadow contrast, sophisticated dark neutral tones, editorial fashion magazine aesthetic, cinematic atmosphere, high-contrast shadows",
  },
  minimal: {
    label: "Minimal Clean",
    emoji: "🤍",
    description: "White backgrounds, clean studio, catalog style",
    scenery: "pure white or soft cream seamless backgrounds, clean even studio softbox lighting, no distracting props, commercial e-commerce catalog style, light marble or frosted glass surfaces, the jewelry is the complete hero",
  },
  streetwear: {
    label: "Gen Z Streetwear",
    emoji: "🧢",
    description: "Urban, candid, youth culture, social-native",
    scenery: "urban outdoor settings with blurred city backgrounds, candid lifestyle energy, Gen Z fashion styling with oversized streetwear, soft natural daylight, concrete walls and urban architecture, social media native aesthetic",
  },
  gifting: {
    label: "Luxury Gifting",
    emoji: "🎁",
    description: "Gift boxes, velvet, premium unboxing",
    scenery: "premium gift box presentations (matte black or blush pink boxes with velvet inserts), elegant unboxing aesthetic, rich velvet fabric surfaces in navy or champagne, subtle luxury props, soft dramatic side lighting",
  },
  lifestyle: {
    label: "Golden Lifestyle",
    emoji: "☀️",
    description: "Warm golden hour, outdoor, aspirational",
    scenery: "soft warm golden hour outdoor lighting, natural environments with blurred foliage or urban backgrounds, warm sun-drenched tones, aspirational lifestyle energy, outdoor cafe or garden path settings, natural bokeh",
  },
  lookbook: {
    label: "Model Lookbook",
    emoji: "📸",
    description: "Model-forward, fashion campaign, confident",
    scenery: "professional model-forward photography, fashion campaign aesthetic, confident directional poses, strong model presence, clean studio backdrop, lookbook-style composition, the jewelry clearly visible at its true worn size on the model",
  },
};

// Appended to ChatGPT turns 2–9 to reinforce design fidelity across the thread
export const ZYVOR_THREAD_CONTINUATION = "\n\nIMPORTANT: Keep the jewelry design EXACTLY as shown in the first image I uploaded — same metal finish, stones, shape, proportions, and all design details. Only the scene/background/model changes. Generate ONE single image in 1:1 square ratio (1080x1080px) — no collage, no text, no watermarks.";

// ---- end zyvor.fashion ----

export const SHUKHAM_THEMES: Record<PromptTheme, { label: string; emoji: string; description: string; scenes: string; tone: string }> = {
  devotional: {
    label: "Devotional & Puja",
    emoji: "🪔",
    description: "Temple vibes, altars, diyas, marigolds",
    scenes: "puja rooms, altar setups, wooden prayer surfaces, marigold and diya arrangements, saffron or deep crimson fabric backgrounds, spiritual gift packaging setups, incense smoke backdrops, brass lamp arrangements",
    tone: "auspicious, devotional, sacred, trust-building",
  },
  love: {
    label: "Love & Harmony",
    emoji: "🌹",
    description: "Romantic, couples, warmth, soft light",
    scenes: "soft blush and rose-gold fabric drapes, rose petal flat-lays, warm candlelit couple gift setups, elegant ivory backgrounds with dried flowers, pastel pink morning light on white marble, romantic garden nooks with jasmine strings, gift box presentations with ribbon and petals",
    tone: "warm, romantic, heartfelt, loving, harmonious",
  },
  calm: {
    label: "Calm & Meditation",
    emoji: "🧘",
    description: "Zen, peaceful, nature, minimal",
    scenes: "minimalist white or warm beige meditation corners, zen garden with raked sand and smooth pebbles, lotus pond reflections at dawn, bamboo and linen flat-lays, soft morning mist on a wooden deck, clean spa-like surfaces with fresh white flowers, crystal singing bowl arrangements",
    tone: "serene, peaceful, grounding, mindful, calming",
  },
  cosmic: {
    label: "Cosmic & Astrology",
    emoji: "🌙",
    description: "Stars, celestial, mystical, night sky",
    scenes: "deep indigo or midnight blue cosmic backdrops with soft star bokeh, crescent moon and constellation overlays, mystical purple velvet fabric flat-lays, celestial mandala backgrounds, moonlit outdoor altar with star-filled sky, dark moody setups with golden cosmic dust particles, zodiac map arrangements",
    tone: "mystical, cosmic, celestial, ethereal, astrological",
  },
  happiness: {
    label: "Happiness & Positivity",
    emoji: "☀️",
    description: "Bright, joyful, sunlit, cheerful",
    scenes: "bright sunlit garden settings with wildflowers, cheerful yellow and orange marigold flat-lays, warm golden hour outdoor scenes, vibrant festival mood with colourful powders and flowers, joyful outdoor morning light on terracotta surfaces, fresh citrus and herb arrangements, sunlit white windowsill setups",
    tone: "joyful, uplifting, vibrant, positive, energetic",
  },
  vastu: {
    label: "Vastu & Home Energy",
    emoji: "🏠",
    description: "Home corners, positive energy spaces",
    scenes: "welcoming home entrance corners with earthy tones, living room energy corners with crystals and plants, warm terracotta and copper tone flat-lays on natural wood, Vastu-aligned northeast corner setups with light and greenery, earth-element displays with clay pots and stones, prosperity corner setups with coins and greenery",
    tone: "grounding, prosperous, harmonious, homely, positive-energy",
  },
  pair: {
    label: "Pair & Set",
    emoji: "👯",
    description: "All uploaded products styled together as a matching set",
    scenes: "both products displayed together on a wooden puja altar with diyas and marigolds, the matching set arranged side by side on a saffron fabric drape, the pair placed symmetrically at a home entrance for protection and positive energy, both items styled together in a premium gift-box flat-lay with tissue and ribbon, the set arranged on a brass tray with incense smoke rising behind, both products together on a meditation corner shelf with candles and fresh flowers, the pair displayed on a velvet surface with soft devotional lighting, both items styled as a coordinated combo kit on a warm terracotta background",
    tone: "coordinated, sacred, gifting-ready, harmonious, premium set-styling",
  },
};
