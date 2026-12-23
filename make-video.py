"""Render the demo output as a terminal-style MP4 (1280x720)."""
from PIL import Image, ImageDraw, ImageFont
import subprocess, os

lines = [l.rstrip() for l in open("demo-output.txt") if l.strip()]
lines = [l for l in lines if not l.startswith(">")]
title = "TrustGate - agent payment trust gate on Terminal 3 (T3N testnet)"
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 19)
tfont = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 26)
W, H, LH, TOP = 1280, 720, 27, 84
os.makedirs("frames", exist_ok=True)
# reveal lines progressively, hold final frame
steps = list(range(1, len(lines) + 1)) + [len(lines)] * 14
for i, n in enumerate(steps):
    img = Image.new("RGB", (W, H), (13, 17, 23))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 56], fill=(22, 27, 34))
    d.text((24, 14), title, font=tfont, fill=(88, 214, 141))
    visible = lines[:n][-22:]
    for j, line in enumerate(visible):
        color = (201, 209, 217)
        if "released=false" in line or "block" in line: color = (248, 113, 113)
        if "released=true" in line or "allow" in line or "verified: intact" in line: color = (88, 214, 141)
        if line.startswith("==") or (line[:2].rstrip(".").isdigit() and ". " in line[:4]): color = (121, 192, 255)
        d.text((24, TOP + j * LH), line[:104], font=font, fill=color)
    img.save(f"frames/f{i:04d}.png")
subprocess.run(["ffmpeg", "-y", "-framerate", "0.7", "-i", "frames/f%04d.png",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "30",
                "trustgate-demo.mp4"], check=True, capture_output=True)
print("video done", os.path.getsize("trustgate-demo.mp4"), "bytes,", len(steps), "frames")
