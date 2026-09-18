import os
import re

def apply_prof_theme(text):
    # Obsidian (#030712, #0a0f1a, #111827) to Navy Blue / Slate
    text = text.replace('#030712', '#0f172a') # Slate 900
    text = text.replace('#0a0f1a', '#1e293b') # Slate 800
    text = text.replace('#111827', '#334155') # Slate 700
    
    # Text and gradients
    text = text.replace('rgba(3, 7, 18,', 'rgba(15, 23, 42,')
    text = text.replace('rgba(10, 15, 26,', 'rgba(30, 41, 59,')
    
    # Clean up the god-tier names so it looks professional in code
    text = text.replace('ROYAL OBSIDIAN & GOLD — Premium Luxury Government Theme', 'ELEGANT NAVY & GOLD — Professional Medical Theme')
    text = text.replace('BEYOND GOD-TIER: CELESTIAL TITLE SYSTEM', 'PROFESSIONAL ELEGANT TITLE SYSTEM')
    text = text.replace('GOD-TIER TITLE SYSTEM', 'PROFESSIONAL TITLE SYSTEM')
    
    # Refine the extreme rainbow gradient in the title to an elegant silver/gold/white gradient
    old_gradient = """#c084fc 0%,
            #f472b6 8%,
            #fb923c 14%,
            #fbbf24 20%,
            #ffffff 28%,
            #34d399 36%,
            #22d3ee 44%,
            #ffffff 50%,
            #38bdf8 56%,
            #a78bfa 64%,
            #ffffff 72%,
            #fbbf24 80%,
            #fb923c 86%,
            #f472b6 92%,
            #c084fc 100%"""
    new_gradient = """#ffffff 0%,
            #fde68a 25%,
            #fbbf24 50%,
            #fde68a 75%,
            #ffffff 100%"""
    text = text.replace(old_gradient, new_gradient)
    
    # Remove glitch animation if present
    text = text.replace('animation: prismaticShine 6s linear infinite, holographicShift 10s ease-in-out infinite, textGlitch 8s ease infinite;', 'animation: prismaticShine 6s linear infinite;')
    
    return text

for filename in ['c:/Users/hi/Desktop/biometrik/scan.html', 'c:/Users/hi/Desktop/biometrik/scan.js']:
    if os.path.exists(filename):
        with open(filename, 'r', encoding='utf-8') as f:
            content = f.read()
        
        new_content = apply_prof_theme(content)
        
        with open(filename, 'w', encoding='utf-8') as f:
            f.write(new_content)
        print(f"Applied Professional Navy & Gold theme to {filename}")
