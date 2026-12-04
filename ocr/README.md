# ocr

오려 쓰기(`slides.html`)가 가사 글자를 읽을 때 쓰는 파일들입니다. 모두 이 브라우저 안에서 돌고, 그림은 밖으로 나가지 않습니다. 직접 고치지 않습니다.

| 파일 | 출처 | 라이선스 |
|---|---|---|
| `tesseract.min.js` `worker.min.js` | npm `tesseract.js` 7.0.0의 `dist/` | Apache-2.0 |
| `tesseract-core-simd-lstm.wasm.js` | npm `tesseract.js-core` 7.0.0 | Apache-2.0 |
| `kor.traineddata.gz` | npm `@tesseract.js-data/kor`의 `4.0.0_best_int/` | Apache-2.0 |

새 판으로 바꿀 때는 같은 이름의 파일을 npm에서 받아 덮어씁니다.
