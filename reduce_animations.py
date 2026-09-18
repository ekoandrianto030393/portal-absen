import os
import re

def reduce_animations(text):
    # We want to remove flashy animations but keep structural ones (like the roster tickers)
    
    # 1. Text Gradients & Glitches (Keep the gradient, remove the movement)
    text = re.sub(r'animation:\s*prismaticShine[^;]+;', '/* animation: prismaticShine removed */', text)
    text = re.sub(r'animation:\s*holographicShift[^;]+;', '/* animation: holographicShift removed */', text)
    text = re.sub(r'animation:\s*textGlitch[^;]+;', '/* animation: textGlitch removed */', text)
    text = re.sub(r'animation:\s*goldShine[^;]+;', '/* animation: goldShine removed */', text)
    text = re.sub(r'animation:\s*shine[^;]+;', '/* animation: shine removed */', text)

    # 2. Pulsing & Breathing Glows
    text = re.sub(r'animation:\s*breathingGlow[^;]+;', '/* animation: breathingGlow removed */', text)
    text = re.sub(r'animation:\s*coronaBreath[^;]+;', '/* animation: coronaBreath removed */', text)
    text = re.sub(r'animation:\s*borderGlowPulse[^;]+;', '/* animation: borderGlowPulse removed */', text)
    text = re.sub(r'animation:\s*glowBorder[^;]+;', '/* animation: glowBorder removed */', text)
    text = re.sub(r'animation:\s*photoGlow[^;]+;', '/* animation: photoGlow removed */', text)
    text = re.sub(r'animation:\s*floatSubtle[^;]+;', '/* animation: floatSubtle removed */', text)

    # 3. Flashy background and celestial elements
    text = re.sub(r'animation:\s*starTwinkle[^;]+;', '/* animation: starTwinkle removed */', text)
    text = re.sub(r'animation:\s*borderRotate[^;]+;', '/* animation: borderRotate removed */', text)
    text = re.sub(r'animation:\s*laserLineSweep[^;]+;', '/* animation: laserLineSweep removed */', text)
    text = re.sub(r'animation:\s*sweep[^;]+;', '/* animation: sweep removed */', text)
    text = re.sub(r'animation:\s*ambientBlob[^;]+;', '/* animation: ambientBlob removed */', text)
    text = re.sub(r'animation:\s*auroraFloat\d[^;]+;', '/* animation: auroraFloat removed */', text)
    text = re.sub(r'animation:\s*floatUp[^;]+;', '/* animation: floatUp removed */', text)
    text = re.sub(r'animation:\s*spin[^;]+;', '/* animation: spin removed */', text)
    
    # Let's also find where multiple animations are defined inline, e.g. "animation: prismaticShine 6s linear infinite, holographicShift 10s ease-in-out infinite, textGlitch 8s ease infinite;"
    # The regex above might not catch it if there are multiple. 
    # Let's just do simple string replacements for the most offensive ones just in case.
    text = text.replace('animation: prismaticShine 6s linear infinite, holographicShift 10s ease-in-out infinite, textGlitch 8s ease infinite;', '/* animations removed */')
    text = text.replace('animation: prismaticShine 6s linear infinite;', '/* animations removed */')
    text = text.replace('animation: prismaticShine 3s linear infinite;', '/* animations removed */')
    text = text.replace('animation: prismaticShine 4s reverse linear infinite, floatSubtle 4s ease-in-out infinite;', '/* animations removed */')
    text = text.replace('animation: prismaticShine 8s linear infinite, floatSubtle 5s ease-in-out infinite reverse;', '/* animations removed */')

    return text

for filename in ['c:/Users/hi/Desktop/biometrik/scan.html', 'c:/Users/hi/Desktop/biometrik/scan.js']:
    if os.path.exists(filename):
        with open(filename, 'r', encoding='utf-8') as f:
            content = f.read()
        
        new_content = reduce_animations(content)
        
        with open(filename, 'w', encoding='utf-8') as f:
            f.write(new_content)
        print(f"Reduced animations in {filename}")
