# pdf

PDF 악보의 쪽을 그림으로 그릴 때 쓰는 파일들입니다(`pages.js`가 PDF를 처음 열 때 불러옵니다). 모두 이 브라우저 안에서 돌고, 파일은 밖으로 나가지 않습니다. 직접 고치지 않습니다.

| 파일 | 출처 | 라이선스 |
|---|---|---|
| `pdf.min.js` `pdf.worker.min.js` | npm `pdfjs-dist` 3.11.174의 `build/` | Apache-2.0 (`LICENSE`) |
| `cmaps/` | 같은 꾸러미의 `cmaps/` 가운데 한글 글자표(`Adobe-Korea1-*` `KSC*` `UniKS-*`) | `cmaps/LICENSE` |

`cmaps/`는 글꼴을 품지 않은 옛 한글 PDF의 글자를 그릴 때만 쓰입니다. 새 판으로 바꿀 때는 같은 이름의 파일을 npm에서 받아 덮어씁니다.
