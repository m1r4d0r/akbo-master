# ocr

오려 쓰기(`slides.html`)가 가사 글자와 제목을 읽을 때 쓰는 파일들입니다. 모두 이 브라우저 안에서 돌고, 그림은 밖으로 나가지 않습니다. 직접 고치지 않습니다.

먼저 PaddleOCR PP-OCRv5 한글 글자 읽기 모델로 읽고, 그 파일들이 없거나 읽다가 실패하면 Tesseract.js로 읽습니다(`lyrics.js`).

## PaddleOCR PP-OCRv5 한글 모델

글자 자리는 `cut.js`가 덩이로 찾아 두므로 글자 자리 찾기(det) 모델은 넣지 않고 글자 읽기(rec) 모델만 넣었습니다.

| 파일 | 출처 | 라이선스 |
|---|---|---|
| `korean_PP-OCRv5_mobile_rec.rten` | npm `@rustors/model-ppocrv5-korean` 0.3.2의 `models/rec.rten` | MIT(꾸러미), 원 모델은 Apache-2.0 |
| `korean_PP-OCRv5_dict.txt` | 같은 꾸러미의 `models/dict.txt`(11,945줄) | 같음 |
| `rusto_rten.js` `rusto_rten_bg.wasm` | npm `@rustors/web` 0.4.1의 `dist/wasm/` | MIT |

- 원 모델은 PaddlePaddle의 [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) `korean_PP-OCRv5_mobile_rec`(Apache-2.0)이고, 공식 받는 곳은 `paddle-model-ecology.bj.bcebos.com`입니다. 공식 파일은 Paddle 추론 형식이라 브라우저에서 바로 돌릴 수 없어서, RustO([byrizki/rusto-rs](https://github.com/byrizki/rusto-rs))가 RTen 형식으로 바꿔 npm에 올린 것을 그대로 썼습니다.
- 실행기 `rusto_rten.js`는 ES 모듈이라 `ppocr.js`가 `import()`로 불러옵니다. 쓰는 것은 `init` → `new RtenModel(bytes)` → `model.run(shape, Float32Array)`뿐입니다. 출력은 [1, 칸 수, 11947] 확률값이고, 글자표는 `['', ...dict.txt, ' ']`입니다(0번은 CTC 빈칸 표시).
- 앞처리(PaddleOCR의 `resize_norm_img`와 같게)는 `lyrics.js`의 `ppInput`에, 모델 실행과 CTC 풀기는 `ppocr.js`(웹 워커)에 있습니다.
- 받은 파일은 브라우저의 Cache Storage(`ppocr.js`의 `CACHE` 이름)에 둡니다. 모델 파일을 바꾸면 이 이름도 바꿔야 새 파일을 받습니다.

## Tesseract.js

| 파일 | 출처 | 라이선스 |
|---|---|---|
| `tesseract.min.js` `worker.min.js` | npm `tesseract.js` 7.0.0의 `dist/` | Apache-2.0 |
| `tesseract-core-simd-lstm.wasm.js` | npm `tesseract.js-core` 7.0.0 | Apache-2.0 |
| `kor.traineddata.gz` | npm `@tesseract.js-data/kor`의 `4.0.0_best_int/` | Apache-2.0 |

## 새 판으로 바꿀 때

같은 이름의 파일을 npm에서 받아 덮어씁니다. 예:

```
npm pack @rustors/model-ppocrv5-korean@0.3.2 @rustors/web@0.4.1
```

PaddleOCR 모델을 바꾸면 `dev/ocrbench.mjs`로 두 엔진을 다시 견줘 봅니다.
