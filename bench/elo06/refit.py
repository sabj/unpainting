#!/usr/bin/env python3
"""Refit both 0.6 Elo ladders from the committed match list, with no run folders, judges or GPU.

  python3 bench/elo06/refit.py [--matches bench/elo06/matches-06.json] [--out DIR]

writes DIR/elo-h2h.{json,md} (headline: vs Auto + head to head) and DIR/elo3.{json,md} (vs Auto only).
Default DIR is bench/elo06/, where the published copies live; the same seed and order give the same numbers."""
import argparse, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import h2h, elo3  # noqa: E402


def refit(matches, out, boots=1000):
    inp = json.load(open(matches))
    doc = h2h.fit_from(inp, boots=boots)
    h2h.write_fit(doc, out)
    d3 = elo3.fit_from(inp["vsAutoOnly"], inp.get("labels") or {}, ["results-fair-06.json"])
    elo3.write(d3, out)
    return doc, d3


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--matches", default=os.path.join(HERE, "matches-06.json"))
    ap.add_argument("--out", default=HERE)
    a = ap.parse_args()
    doc, d3 = refit(a.matches, a.out)
    print(h2h.markdown(doc))
    print(f"wrote {a.out}/elo-h2h.{{json,md}} and {a.out}/elo3.{{json,md}}")


if __name__ == "__main__":
    main()
