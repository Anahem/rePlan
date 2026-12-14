# Skincare products: library CSV guide

How to build a CSV of skincare products that the app's library import accepts (More → Import →
Library CSV). Start from the header line and example row at the end of this guide. This guide is written so it can be pasted into another chat as context. It describes the importer as
it is in the code (`packages/shared/src/csv.ts`, `apps/server/src/imports/service.ts`).

## File format

- UTF-8 CSV, comma-separated, one header row. In Excel use **Save As → CSV UTF-8 (Comma
  delimited)**. A leading BOM is fine, and CRLF or LF line endings both work.
- If your Excel uses `;` as the list separator (some European regional settings), the file will
  not import: the column separator must be a comma.
- Wrap a cell in double quotes if it contains a comma, for example `"Cleanser, gentle"`. A quote
  inside a quoted cell is written twice (`""`). The quote must start the cell: quote the whole
  cell, not part of it.
- Blank lines are skipped. The whole file must be under 256 KB (several thousand products).

## Columns

The header must use exactly these names (any order, any letter case). **Any other column, such
as `brand` or `notes`, makes the whole file fail** with "Unknown column(s)". Only `name` and
`kind` have to be present, but keeping all eight is simplest.

| Column            | For products                                      | Rules                                                    |
| ----------------- | ------------------------------------------------- | -------------------------------------------------------- |
| `name`            | Full product name, ideally with the brand         | Required, 1–120 characters                               |
| `kind`            | Always `product`                                  | `exercise`, `product` or `staple`; case doesn't matter   |
| `tags`            | Product type, actives, time of day                | List separated by `;`                                    |
| `aliases`         | Short names you might type or use in a block file | List separated by `;`                                    |
| `log_type`        | Leave empty                                       | Exercise only. If filled, must be a valid exercise value |
| `per_side`        | Leave empty                                       | Exercise only. If filled, must be true/false/yes/no/1/0  |
| `equipment`       | Leave empty                                       | Exercise only, ignored for products                      |
| `primary_muscles` | Leave empty                                       | Exercise only, ignored for products                      |

A product row therefore ends in four empty cells: `...,tags,aliases,,,,`.

## Tags

- Separate tags with `;` and no other character. Spaces around them are trimmed.
- The app lowercases tags and turns spaces into hyphens, so `Vitamin C` becomes `vitamin-c`.
  Write them that way to start with so the file matches what you see in the app.
- Tags are how blocks choose products: a block slot lists tags, and a product can go in that
  slot only if it has **all** of the slot's tags. So keep one spelling per idea across the whole
  file (pick `moisturiser` or `moisturizer`, not both).
- Suggested scheme:
  - one **product type** tag on every row: `cleanser`, `toner`, `essence`, `serum`,
    `treatment`, `retinoid`, `exfoliant`, `moisturiser`, `eye-cream`, `sunscreen`, `mask`,
    `oil`, `lip`, `spot-treatment`;
  - **actives** where they apply: `niacinamide`, `vitamin-c`, `aha`, `bha`, `azelaic-acid`,
    `hyaluronic-acid`, `ceramides`, `peptides`, `spf`;
  - optionally **time of day**: `am`, `pm`, or both.
- Extra tags never hurt: a slot only checks that its own tags are present.

## Names and aliases

- Names are compared after lowercasing and replacing punctuation with spaces (`+` and `%` are
  kept). So `CeraVe Hydrating Cleanser`, `cerave hydrating-cleanser` and `CERAVE HYDRATING
CLEANSER` count as the same name.
- Each name and each alias must be unique among products, including archived ones. A row whose
  name or any alias already belongs to a product in the app shows as **exists** in the preview
  and is skipped: the import never updates an existing product. Change existing ones in the app.
- Two rows with the same name in one file: the second is an error.
- Aliases are optional. Add the short names you would use in a block import file (for example
  `Retinal 0.1%`) so that the block import matches them to the product without asking.

## Brand and notes

The app stores a **brand** and **notes** for each product, but the CSV has no columns for them
(SPEC §4 lists only the eight columns above). Put the brand at the start of the name if you want
it searchable. Brand and notes can be filled in afterwards on each product's page (More →
Library → product).

## Importing

1. More → Import → **Library CSV**, then choose the file or paste its text.
2. The preview lists each row as **new**, **exists** or **error** (with the line number and the
   reason). File-level problems, like an unknown column, reject the whole file.
3. **Confirm** creates only the new rows. Fix error rows in the file and import it again: rows
   already created will show as exists and be skipped.

## Header and example row

Copy the header line exactly; each product is one more line like the second.

```csv
name,kind,tags,aliases,log_type,per_side,equipment,primary_muscles
CeraVe Hydrating Facial Cleanser,product,cleanser;am;pm,Hydrating Cleanser;CeraVe Cleanser,,,,
```
