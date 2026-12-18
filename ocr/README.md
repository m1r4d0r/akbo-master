# ocr

오려 쓰기(`slides.html`)가 가사 글자와 제목을 읽고, 작은 악보 그림을 키울 때 쓰는 파일들입니다. 모두 이 브라우저 안에서 돌고, 그림은 밖으로 나가지 않습니다. 직접 고치지 않습니다.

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

## waifu2x (작은 악보 키우기)

오선 간격이 좁은(8화소 미만) 작은 악보 그림을 읽기 전에 2배로 키울 때 씁니다(`upscale.js`, 웹 워커). 실행기는 위의 `rusto_rten.js`이고, ONNX 파일을 변환 없이 그대로 읽습니다.

| 파일 | 출처 | 라이선스 |
|---|---|---|
| `waifu2x_cunet_art_noise1_scale2x.onnx` | [nagadomi/nunif](https://github.com/nagadomi/nunif)의 waifu2x ONNX 모델 20250502판 `cunet/art/noise1_scale2x.onnx`(Hugging Face [deepghs/waifu2x_onnx](https://huggingface.co/deepghs/waifu2x_onnx)에서 받음, 5.2MB, sha256 `8676098939edfb0f…`) | MIT |

- 입력은 [1, 3, 높이, 너비] RGB 0~1, 출력은 2배에서 둘레 36화소씩을 뺀 크기입니다(입력 둘레 18화소를 먹습니다). `upscale.js`가 그림을 큰 조각(640)으로 고르게 나눠 둘레를 붙여 돌립니다. 모델 안에 조각 전체의 평균을 보는 층이 있어 조각을 작게 나누면 결과가 달라집니다.
- 실행기는 둘입니다. 브라우저가 그래픽 카드(WebGPU)를 내주면 아래 onnxruntime-web으로 GPU에서 돌리고, 아니면(가속이 꺼졌거나 지원하지 않는 브라우저, 장치를 만들지 못한 때) 위의 RTen으로 CPU에서 돌립니다. 이 PC의 Edge(NVIDIA)에서 600×600 조각이 GPU 0.2초, CPU 14초였습니다. RTen의 npm 빌드에는 WebGPU가 들어 있지 않습니다(`initWebGpu`가 false)
- 받은 파일은 Cache Storage(`upscale.js`의 `CACHE` 이름)에 둡니다.
- 같은 판의 Swin-UNet 4배 모델(19MB)도 견줘 봤으나 이 작은 CUNet 2배가 음표·가사 인식 모두 나았습니다.

### onnxruntime-web (그래픽 가속)

| 파일 | 출처 | 라이선스 |
|---|---|---|
| `ort/ort.webgpu.min.mjs` `ort/ort-wasm-simd-threaded.asyncify.mjs` `ort/ort-wasm-simd-threaded.asyncify.wasm`(29MB) | npm `onnxruntime-web` 1.31.1의 `dist/` | MIT(Microsoft) |

- WebGPU를 쓸 수 있을 때만, 작은 악보를 처음 키울 때 한 번 받습니다. 스레드는 하나만 씁니다(여러 스레드는 GitHub Pages에서 줄 수 없는 cross-origin isolation이 있어야 합니다)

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
