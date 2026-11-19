"""
Pokemon TCG set mapping: English (pokemontcg.io) + Japanese (printed set codes, TCGdex).

English image URL: https://images.pokemontcg.io/{set_code}/{number}_hires.png
Japanese image:    TCGdex  https://api.tcgdex.net/v2/ja/cards/{SetCode}-{number}  (field "image" + "/high.png")

Changes from the original mapping:
  * Added Japanese sets keyed by the code printed on the card (SV2a, s12a, M2, ...).
  * Fixed lookup: the old partial match let "XY" or "151" match many sets and returned the
    first hit. Now: exact -> normalised -> unique whole-word match. Ambiguous -> None.
  * "Mega Evolution Phantom Forces" -> "Phantasmal Flames" (me2). Verify newer ME sets.
  * Added promo sets.
Sets I could not confirm are marked UNVERIFIED; resolve them at runtime with
resolve_jp_via_tcgdex() before trusting them.
"""

import json
import re
import urllib.parse
import urllib.request
from typing import Optional

# ---------------------------------------------------------------- English
SET_CODES = {
    # WotC era
    "Base Set": "base1", "Jungle": "base2", "Fossil": "base3", "Base Set 2": "base4",
    "Team Rocket": "base5", "Gym Heroes": "gym1", "Gym Challenge": "gym2",
    "Neo Genesis": "neo1", "Neo Discovery": "neo2", "Neo Revelation": "neo3",
    "Neo Destiny": "neo4", "Legendary Collection": "base6",
    "Expedition Base Set": "ecard1", "Aquapolis": "ecard2", "Skyridge": "ecard3",
    # EX era
    "EX Ruby & Sapphire": "ex1", "EX Sandstorm": "ex2", "EX Dragon": "ex3",
    "EX Team Magma vs Team Aqua": "ex4", "EX Hidden Legends": "ex5",
    "EX FireRed & LeafGreen": "ex6", "EX Team Rocket Returns": "ex7", "EX Deoxys": "ex8",
    "EX Emerald": "ex9", "EX Unseen Forces": "ex10", "EX Delta Species": "ex11",
    "EX Legend Maker": "ex12", "EX Holon Phantoms": "ex13", "EX Crystal Guardians": "ex14",
    "EX Dragon Frontiers": "ex15", "EX Power Keepers": "ex16",
    # Diamond & Pearl / Platinum
    "Diamond & Pearl": "dp1", "Mysterious Treasures": "dp2", "Secret Wonders": "dp3",
    "Great Encounters": "dp4", "Majestic Dawn": "dp5", "Legends Awakened": "dp6",
    "Stormfront": "dp7", "Platinum": "pl1", "Rising Rivals": "pl2",
    "Supreme Victors": "pl3", "Arceus": "pl4",
    # HGSS
    "HeartGold SoulSilver": "hgss1", "HeartGold & SoulSilver": "hgss1", "HGSS": "hgss1",
    "Unleashed": "hgss2", "Undaunted": "hgss3", "Triumphant": "hgss4",
    "Call of Legends": "col1",
    # Black & White
    "Black & White": "bw1", "Emerging Powers": "bw2", "Noble Victories": "bw3",
    "Next Destinies": "bw4", "Dark Explorers": "bw5", "Dragons Exalted": "bw6",
    "Dragon Vault": "dv1", "Boundaries Crossed": "bw7", "Plasma Storm": "bw8",
    "Plasma Freeze": "bw9", "Plasma Blast": "bw10", "Legendary Treasures": "bw11",
    # XY
    "XY": "xy1", "Flashfire": "xy2", "Furious Fists": "xy3", "Phantom Forces": "xy4",
    "Primal Clash": "xy5", "Roaring Skies": "xy6", "Ancient Origins": "xy7",
    "BREAKthrough": "xy8", "BREAKpoint": "xy9", "Generations": "g1",
    "Fates Collide": "xy10", "Steam Siege": "xy11", "Evolutions": "xy12",
    # Sun & Moon
    "Sun & Moon": "sm1", "Guardians Rising": "sm2", "Burning Shadows": "sm3",
    "Shining Legends": "sm35", "Crimson Invasion": "sm4", "Ultra Prism": "sm5",
    "Forbidden Light": "sm6", "Celestial Storm": "sm7", "Dragon Majesty": "sm75",
    "Lost Thunder": "sm8", "Team Up": "sm9", "Unbroken Bonds": "sm10",
    "Unified Minds": "sm11", "Hidden Fates": "sm115", "Cosmic Eclipse": "sm12",
    # Sword & Shield
    "Sword & Shield": "swsh1", "Rebel Clash": "swsh2", "Darkness Ablaze": "swsh3",
    "Champion's Path": "swsh35", "Vivid Voltage": "swsh4", "Shining Fates": "swsh45",
    "Battle Styles": "swsh5", "Chilling Reign": "swsh6", "Evolving Skies": "swsh7",
    "Celebrations": "cel25", "Fusion Strike": "swsh8", "Brilliant Stars": "swsh9",
    "Astral Radiance": "swsh10", "Pokemon GO": "pgo", "Pokémon GO": "pgo",
    "Lost Origin": "swsh11", "Silver Tempest": "swsh12", "Crown Zenith": "swsh125",
    # Scarlet & Violet
    "Scarlet & Violet": "sv1", "Paldea Evolved": "sv2", "Obsidian Flames": "sv3",
    "151": "sv35", "Paradox Rift": "sv4", "Paldean Fates": "sv45",
    "Temporal Forces": "sv5", "Twilight Masquerade": "sv6", "Shrouded Fable": "sv65",
    "Stellar Crown": "sv7", "Surging Sparks": "sv8", "Prismatic Evolutions": "sv8pt5",
    "Journey Together": "sv9", "Destined Rivals": "sv10",
    "Black Bolt": "zsv10pt5", "White Flare": "rsv10pt5",
    # Mega Evolution
    "Mega Evolution": "me1",
    "Phantasmal Flames": "me2",
    "Ascended Heroes": "me2pt5",   # UNVERIFIED code
    "Perfect Order": "me3",        # UNVERIFIED code
    # Promos
    "SVP Black Star Promos": "svp", "SWSH Black Star Promos": "swshp",
    "SM Black Star Promos": "smp", "XY Black Star Promos": "xyp",
    "BW Black Star Promos": "bwp", "DP Black Star Promos": "dpp",
    "HGSS Black Star Promos": "hsp", "WotC Black Star Promos": "basep",
}

# ---------------------------------------------------------------- Japanese
# code (as printed on the card) -> (English name, Japanese name, tcgdex series id)
JP_SETS = {
    # Scarlet & Violet
    "SV1S": ("Scarlet ex", "スカーレットex", "SV"),
    "SV1V": ("Violet ex", "バイオレットex", "SV"),
    "SV1a": ("Triplet Beat", "トリプレットビート", "SV"),
    "SV2P": ("Snow Hazard", "スノーハザード", "SV"),
    "SV2D": ("Clay Burst", "クレイバースト", "SV"),
    "SV2a": ("Pokémon Card 151", "ポケモンカード151", "SV"),
    "SV3": ("Ruler of the Black Flame", "黒炎の支配者", "SV"),
    "SV3a": ("Raging Surf", "レイジングサーフ", "SV"),
    "SV4K": ("Ancient Roar", "古代の咆哮", "SV"),
    "SV4M": ("Future Flash", "未来の一閃", "SV"),
    "SV4a": ("Shiny Treasure ex", "シャイニートレジャーex", "SV"),
    "SV5K": ("Wild Force", "ワイルドフォース", "SV"),
    "SV5M": ("Cyber Judge", "サイバージャッジ", "SV"),
    "SV5a": ("Crimson Haze", "クリムゾンヘイズ", "SV"),
    "SV6": ("Mask of Change", "変幻の仮面", "SV"),
    "SV6a": ("Night Wanderer", "ナイトワンダラー", "SV"),
    "SV7": ("Stellar Miracle", "ステラミラクル", "SV"),
    "SV7a": ("Paradise Dragona", "楽園ドラゴーナ", "SV"),
    "SV8": ("Super Electric Breaker", "超電ブレイカー", "SV"),
    "SV8a": ("Terastal Fest ex", "テラスタルフェスex", "SV"),
    "SV9": ("Battle Partners", "バトルパートナーズ", "SV"),
    "SV9a": ("Heat Wave Arena", "熱風のアリーナ", "SV"),
    "SV10": ("The Glory of Team Rocket", "ロケット団の栄光", "SV"),
    "SV11B": ("Black Bolt", "ブラックボルト", "SV"),
    "SV11W": ("White Flare", "ホワイトフレア", "SV"),
    "SV-P": ("Scarlet & Violet Promo", "SVプロモ", "SV"),
    # Mega era (newer M-series sets: resolve via TCGdex)
    "M1L": ("Mega Brave", "メガブレイブ", "M"),
    "M1S": ("Mega Symphonia", "メガシンフォニア", "M"),
    "M2": ("Inferno X", "インフェルノX", "M"),
    "M2a": ("MEGA Dream ex", "MEGAドリームex", "M"),
    # Sword & Shield
    "s1W": ("Sword", "ソード", "S"), "s1H": ("Shield", "シールド", "S"),
    "s1a": ("VMAX Rising", "VMAXライジング", "S"),
    "s2": ("Rebellion Crash", "反逆クラッシュ", "S"),
    "s2a": ("Explosive Walker", "爆熱ウォーカー", "S"),
    "s3": ("Infinity Zone", "ムゲンゾーン", "S"),
    "s3a": ("Legendary Heartbeat", "伝説の鼓動", "S"),
    "s4": ("Astonishing Volt Tackle", "仰天のボルテッカー", "S"),
    "s4a": ("Shiny Star V", "シャイニースターV", "S"),
    "s5I": ("Single Strike Master", "一撃マスター", "S"),
    "s5R": ("Rapid Strike Master", "連撃マスター", "S"),
    "s5a": ("Peerless Fighters", "双璧のファイター", "S"),
    "s6H": ("Silver Lance", "白銀のランス", "S"),
    "s6K": ("Jet-Black Spirit", "漆黒のガイスト", "S"),
    "s6a": ("Eevee Heroes", "イーブイヒーローズ", "S"),
    "s7D": ("Skyscraping Perfection", "摩天パーフェクト", "S"),
    "s7R": ("Blue Sky Stream", "蒼空ストリーム", "S"),
    "s8": ("Fusion Arts", "フュージョンアーツ", "S"),
    "s8a": ("25th Anniversary Collection", "25th ANNIVERSARY COLLECTION", "S"),
    "s8b": ("VMAX Climax", "VMAXクライマックス", "S"),
    "s9": ("Star Birth", "スターバース", "S"),
    "s9a": ("Battle Region", "バトルリージョン", "S"),
    "s10D": ("Time Gazer", "タイムゲイザー", "S"),
    "s10P": ("Space Juggler", "スペースジャグラー", "S"),
    "s10a": ("Dark Phantasma", "ダークファンタズマ", "S"),
    "s10b": ("Pokémon GO", "Pokémon GO", "S"),
    "s11": ("Lost Abyss", "ロストアビス", "S"),
    "s11a": ("Incandescent Arcana", "白熱のアルカナ", "S"),
    "s12": ("Paradigm Trigger", "パラダイムトリガー", "S"),
    "s12a": ("VSTAR Universe", "VSTARユニバース", "S"),
    "S-P": ("Sword & Shield Promo", "Sプロモ", "S"),
    # Sun & Moon
    "SM1S": ("Collection Sun", "コレクション サン", "SM"),
    "SM1M": ("Collection Moon", "コレクション ムーン", "SM"),
    "SM1+": ("Strength Expansion Pack Sun & Moon", "強化拡張パック サン&ムーン", "SM"),
    "SM2K": ("Islands Await You", "キミを待つ島々", "SM"),
    "SM2L": ("Alolan Moonlight", "アローラの月光", "SM"),
    "SM2+": ("Facing a New Trial", "新たなる試練の向こう", "SM"),
    "SM3N": ("Darkness that Consumes Light", "光を喰らう闇", "SM"),
    "SM3H": ("To Have Seen the Battle Rainbow", "戦いの虹を見たか", "SM"),
    "SM3+": ("Shining Legends", "シャイニーレジェンド", "SM"),
    "SM4S": ("Awakened Heroes", "覚醒の勇者", "SM"),
    "SM4A": ("Ultradimensional Beasts", "超次元の暴獣", "SM"),
    "SM4+": ("GX Battle Boost", "GXバトルブースト", "SM"),
    "SM5S": ("Ultra Sun", "ウルトラサン", "SM"),
    "SM5M": ("Ultra Moon", "ウルトラムーン", "SM"),
    "SM5+": ("Ultra Force", "ウルトラフォース", "SM"),
    "SM6": ("Forbidden Light", "禁断の光", "SM"),
    "SM6a": ("Dragon Storm", "ドラゴンストーム", "SM"),
    "SM6b": ("Champion Road", "チャンピオンロード", "SM"),
    "SM7": ("Charisma of the Cracked Sky", "裂空のカリスマ", "SM"),
    "SM7a": ("Thunderclap Spark", "迅雷スパーク", "SM"),
    "SM7b": ("Fairy Rise", "フェアリーライズ", "SM"),
    "SM8": ("Super-Burst Impact", "超爆インパクト", "SM"),
    "SM8a": ("Dark Order", "ダークオーダー", "SM"),
    "SM8b": ("GX Ultra Shiny", "GXウルトラシャイニー", "SM"),
    "SM9": ("Tag Bolt", "タッグボルト", "SM"),
    "SM9a": ("Night Unison", "ナイトユニゾン", "SM"),
    "SM9b": ("Full Metal Wall", "フルメタルウォール", "SM"),
    "SM10": ("Double Blaze", "ダブルブレイズ", "SM"),
    "SM10a": ("GG End", "GGエンド", "SM"),
    "SM10b": ("Sky Legend", "スカイレジェンド", "SM"),
    "SM11": ("Miracle Twin", "ミラクルツイン", "SM"),
    "SM11a": ("Remix Bout", "リミックスバウト", "SM"),
    "SM11b": ("Dream League", "ドリームリーグ", "SM"),
    "SM12": ("Alter Genesis", "オルタージェネシス", "SM"),
    "SM12a": ("Tag All Stars", "タッグオールスターズ", "SM"),
    "SM-P": ("Sun & Moon Promo", "SMプロモ", "SM"),
    # Vintage (verify series ids with resolve_jp_via_tcgdex)
    "PMCG1": ("Expansion Pack (Base Set)", "拡張パック", "PMCG"),
    "PMCG2": ("Pokémon Jungle", "ポケモンジャングル", "PMCG"),
    "PMCG3": ("Mystery of the Fossils", "化石の秘密", "PMCG"),
    "PMCG4": ("Rocket Gang (Team Rocket)", "ロケット団", "PMCG"),
    "PMCG5": ("Leaders' Stadium (Gym Heroes)", "リーダーズスタジアム", "PMCG"),
    "PMCG6": ("Challenge from the Darkness (Gym Challenge)", "闇からの挑戦", "PMCG"),
    "neo1": ("Neo Genesis (Gold, Silver, to a New World)", "金、銀、新世界へ…", "neo"),
    "neo2": ("Neo Discovery (Crossing the Ruins)", "遺跡をこえて…", "neo"),
    "neo3": ("Neo Revelation (Awakening Legends)", "めざめる伝説", "neo"),
    "neo4": ("Neo Destiny (Darkness, and to Light)", "闇、そして光へ…", "neo"),
}

# Rarity marks printed on Japanese cards (for the Rarity item specific / title)
JP_RARITY = {
    "C": "Common", "U": "Uncommon", "R": "Rare", "RR": "Double Rare", "RRR": "Triple Rare",
    "SR": "Super Rare", "UR": "Ultra Rare", "HR": "Hyper Rare", "AR": "Art Rare",
    "SAR": "Special Art Rare", "SSR": "Shiny Super Rare", "S": "Shiny Rare",
    "CHR": "Character Rare", "CSR": "Character Super Rare", "ACE": "ACE SPEC Rare",
    "K": "Radiant Rare", "TR": "Trainer Rare", "PR": "Promo", "MUR": "Mega Ultra Rare",
    "MA": "Mirror/Master Ball Pattern",
}

_JP_BY_CODE = {k.lower(): k for k in JP_SETS}


# ---------------------------------------------------------------- helpers
def _norm(s: str) -> str:
    s = s.lower().replace("é", "e").replace("&", " and ")
    s = re.sub(r"[^a-z0-9\u3040-\u30ff\u4e00-\u9fff+ ]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


_EN_NORM = {_norm(k): v for k, v in SET_CODES.items()}
_JP_NAME_NORM = {}
for _code, (_en, _jp, _ser) in JP_SETS.items():
    _JP_NAME_NORM[_norm(_en)] = _code
    _JP_NAME_NORM[_norm(_jp)] = _code


_JP_NAME_NORM["151"] = "SV2a"  # short alias; EN "151" wins in auto mode


def is_japanese_text(s: str) -> bool:
    return bool(re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", s or ""))


def _unique_word_match(query: str, names: dict) -> Optional[str]:
    """Match only on whole-word containment, min length 5, and only if unique."""
    q = _norm(query)
    if len(q) < 5:
        return None
    hits = {v for n, v in names.items()
            if re.search(rf"(^| ){re.escape(q)}( |$)", n) or re.search(rf"(^| ){re.escape(n)}( |$)", q)}
    return hits.pop() if len(hits) == 1 else None


def get_set(set_name: str, language: Optional[str] = None) -> Optional[dict]:
    """
    Resolve a set. language: 'EN', 'JP' or None (auto).
    Returns {"language", "code", "name_en", "name_jp", "series"} or None.
    Auto mode: JP if the text is Japanese or equals a printed JP code (SV2a, s12a...);
    English names are tried first when both exist (e.g. "Pokémon GO", "Black Bolt").
    """
    if not set_name:
        return None
    lang = (language or "").upper()[:2] or None
    raw = set_name.strip()

    def jp_result(code):
        en, jp, ser = JP_SETS[code]
        return {"language": "JP", "code": code, "name_en": en, "name_jp": jp, "series": ser}

    def en_result(code):
        return {"language": "EN", "code": code, "name_en": raw, "name_jp": None, "series": None}

    if lang in (None, "JP", "JA"):
        # exact printed code (case-insensitive)
        if raw.lower() in _JP_BY_CODE and (lang or is_japanese_text(raw) or raw not in SET_CODES):
            return jp_result(_JP_BY_CODE[raw.lower()])
        if _norm(raw) in _JP_NAME_NORM and (lang or is_japanese_text(raw) or _norm(raw) not in _EN_NORM):
            return jp_result(_JP_NAME_NORM[_norm(raw)])
    if lang in (None, "EN"):
        if _norm(raw) in _EN_NORM:
            return en_result(_EN_NORM[_norm(raw)])
    if lang in (None, "JP", "JA"):
        if _norm(raw) in _JP_NAME_NORM:
            return jp_result(_JP_NAME_NORM[_norm(raw)])
    # unique whole-word fallback
    if lang in (None, "EN"):
        c = _unique_word_match(raw, _EN_NORM)
        if c:
            return en_result(c)
    if lang in (None, "JP", "JA"):
        c = _unique_word_match(raw, _JP_NAME_NORM)
        if c:
            return jp_result(c)
    return None


def get_set_code(set_name: str, language: Optional[str] = None) -> Optional[str]:
    """Backwards compatible with the old API: returns just the code."""
    r = get_set(set_name, language)
    return r["code"] if r else None


def _card_local_id(card_number: str) -> str:
    return (card_number or "").split("/")[0].strip()


def get_image_url(set_name: str, card_number: str, language: Optional[str] = None,
                  timeout: int = 8) -> Optional[str]:
    """Reference image URL. JP uses TCGdex (network); returns None if it cannot be resolved."""
    r = get_set(set_name, language)
    if not r:
        return None
    num = _card_local_id(card_number)
    if r["language"] == "EN":
        n = num.lstrip("0") or "0"
        return f"https://images.pokemontcg.io/{r['code']}/{n}_hires.png"
    # Japanese: try zero-padded then raw local id
    for local in dict.fromkeys([num.zfill(3), num]):
        url = f"https://api.tcgdex.net/v2/ja/cards/{urllib.parse.quote(r['code'])}-{urllib.parse.quote(local)}"
        try:
            with urllib.request.urlopen(url, timeout=timeout) as resp:
                data = json.load(resp)
            if data.get("image"):
                return data["image"] + "/high.png"
        except Exception:
            continue
    return None


def resolve_jp_via_tcgdex(query: str, timeout: int = 8) -> Optional[dict]:
    """Runtime fallback for JP sets missing from JP_SETS (needs network)."""
    try:
        url = "https://api.tcgdex.net/v2/ja/sets?name=" + urllib.parse.quote(query)
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            data = json.load(resp)
        return data[0] if data else None
    except Exception:
        return None


if __name__ == "__main__":
    for q, l in [("SV2a", None), ("Twilight Masquerade", None), ("151", "EN"), ("151", "JP"),
                 ("ポケモンカード151", None), ("XY", None), ("Pokémon GO", "JP"), ("s12a", None),
                 ("Phantom", None), ("Black Bolt", "JP"), ("SV11B", None)]:
        print(q, l, "->", get_set(q, l))
