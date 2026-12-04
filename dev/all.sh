#!/bin/sh
# 모든 시험 묶음을 채점해 묶음별 정확도를 한 줄씩 적는다(dev 폴더에서 실행): sh all.sh [묶음...]
T=${TMPDIR:-/tmp}
SETS=${*:-"A B C D E F G H S T KH KL AL HL EL P1 P2 P3 PH1 PH2 LEAD"}
for x in $SETS; do [ -d cases/$x ] && echo $x; done | xargs -P 2 -I{} sh -c "node score.cjs cases/{} -v > $T/s_{}.txt 2>&1"
for x in $SETS; do
  [ -d cases/$x ] || continue
  printf "%s  " $x; tail -2 $T/s_$x.txt | head -1
done
