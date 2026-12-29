C(){ node "$(dirname "$0")/../ui-polish/capture.mjs" "$@" | cut -c1-210; }
OPEN="const b=await p.getByText('补发加盖公章的报价单').boundingBox();await p.mouse.click(b.x+20,b.y+8);await p.waitForURL(/objects/);await p.waitForTimeout(1500)"
C lead d follow-ups-1440=~/follow-ups "follow-ups-done-1440=~/follow-ups?status=DONE" employee-1440=~ "record-followups-1440=~/follow-ups@@$OPEN"
C admin d admin-1440=~ statistics-1440=~/statistics "statistics-compare-1440=~/statistics?compare=1"
C lead m follow-ups-390=~/follow-ups employee-390=~ "record-followups-390=~/follow-ups@@$OPEN"
C admin m admin-390=~ statistics-390=~/statistics "statistics-compare-390=~/statistics?compare=1"
C admin n admin-1280=~ statistics-1280=~/statistics
C lead n follow-ups-1280=~/follow-ups employee-1280=~
