from pathlib import Path
p = Path("worker/studio_worker/segment.py")
t = p.read_text(encoding="utf-8")
t = t.replace("FLOOR, CEILING = 0.20, 0.80", "FLOOR, CEILING = 0.30, 0.70", 1)
t = t.replace("""# The softmax never reaches 0 or 1, so raw `1 - P(background)` keeps a visible
# floor even in empty sky (0.18 on a test portrait). This ramp maps confident
# background to 0 and confident subject to 1 while leaving intermediate
# probabilities as a genuine antialiased edge.""",
"""# The softmax never reaches 0 or 1. Measured on a test portrait, empty sky sits
# at 0.083 and the subject at 0.983, with a few uncertain corner pixels near
# 0.28. The ramp below maps that uncertain band to 0 and confident subject to 1
# while the 0.30-0.70 range stays a genuine antialiased edge.""", 1)
p.write_text(t, encoding="utf-8")
print("ok", "0.30, 0.70" in t)
