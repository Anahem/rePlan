# Supplements and cycles: import guide

How to bring supplements and cycle compounds into the app (More → Import), and how to write a
supplements or cycle block with doses as a JSON file. Written so it can be pasted into another
chat as context. It describes the importer as it is in the code (`packages/shared/src/csv.ts`,
`packages/shared/src/block.ts`).

Supplements blocks and cycle blocks share **one library list**: every item is of kind
`supplement`, whichever block uses it (DECISIONS.md #98).

## 1. Library CSV

Same file format as the skincare guide (`docs/import/skincare-products-guide.md`): UTF-8,
comma-separated, one header row, lists separated by `;`, under 256 KB.

| Column    | For supplements                                             | Rules                      |
| --------- | ----------------------------------------------------------- | -------------------------- |
| `name`    | Full name, ideally with strength, e.g. `Vitamin D3 4000 IU` | Required, 1–120 characters |
| `kind`    | Always `supplement`                                         | `product` or `supplement`  |
| `tags`    | Type and purpose, used by block slots                       | List separated by `;`      |
| `aliases` | Short names you might use in a block file                   | List separated by `;`      |
| `brand`   | Optional                                                    | Up to 500 characters       |
| `notes`   | Optional, e.g. "with food"                                  | Up to 500 characters       |

Suggested tags: a **type** on every row (`vitamin`, `mineral`, `omega-3`, `protein`,
`creatine`, `compound`, `ancillary`, …) and optionally **when** (`am`, `pm`, `with-food`).
A slot accepts an item only if the item has **all** the slot's tags, so keep one spelling per
idea.

The dose does **not** go in the library: the same item can have a different dose in each
block, and the dose can change during a block. It goes in the block (below).

```csv
name,kind,tags,aliases,brand,notes
Vitamin D3 4000 IU,supplement,vitamin;am,Vit D;D3,,with food
Omega-3 Fish Oil,supplement,omega-3;with-food,Fish oil,,
```

## 2. Block JSON with doses

A block file is the format of SPEC §4, with `"kind": "supplements"` or `"kind": "cycle"`.
Each slot may have:

- `dose`: free text, up to 120 characters: `"2 capsules"`, `"250 mg"`, `"0.5 ml"`;
- `dose_steps`: planned changes, `[{ "from_week": 5, "dose": "500 mg" }]`, in week order.
  Week 1 starts on the day the block is activated (days 1–7), week 2 on day 8, and so on. A
  slot with steps needs a starting `dose`.

Other dosage-like fields (`amount`, `ml`, `dosage`, `weight`, …) are refused: use `dose`.
An unplanned change later is just an edit of the block in the app; it applies from that day.

```json
{
  "schema_version": 1,
  "kind": "cycle",
  "name": "Cycle 1",
  "duration": { "weeks": 12 },
  "schedule": {
    "pattern": "daily",
    "sessions": [
      {
        "key": "am",
        "name": "AM",
        "slots": [
          {
            "key": "main",
            "label": "Main compound",
            "tags": ["compound"],
            "default": "Compound A",
            "dose": "250 mg",
            "dose_steps": [
              { "from_week": 5, "dose": "500 mg" },
              { "from_week": 11, "dose": "250 mg" }
            ]
          }
        ]
      }
    ]
  },
  "rules": []
}
```

For a weekly pattern (different days), use `"pattern": "weekly"` with `"days": { "mon": [...],
… "sun": [] }` as in SPEC §4; an empty day is a day off.

## Importing

1. Import the library CSV first (More → Import → **Library CSV**), so the block's item names
   match.
2. More → Import → **Block JSON** → Preview. Names it can't match can be mapped to an existing
   item (saved as an alias) or created.
3. **Import as draft**, check it under Blocks, then activate it with its start date: that date
   is week 1 for the dose changes.
