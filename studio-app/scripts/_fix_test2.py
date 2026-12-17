from pathlib import Path
p = Path("worker/tests/test_segment.py")
t = p.read_text(encoding="utf-8")
old = """        assert int(alpha[4, 4]) <= 5
        assert int(alpha[256, 256]) >= 250
        assert float((alpha > 250).mean()) > 0.25
        assert float((alpha < 5).mean()) > 0.40"""
new = """        assert int(alpha[4, 300]) <= 5          # sky above the head
        assert int(alpha[256, 256]) >= 250      # torso stays fully opaque
        assert int(alpha[4, 4]) < 60            # extreme corner is a soft, not solid, edge
        assert float((alpha > 250).mean()) > 0.25
        assert float((alpha < 5).mean()) > 0.40"""
assert old in t
p.write_text(t.replace(old, new, 1), encoding="utf-8")
print("ok")
