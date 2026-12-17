// Frozen before the R43 product edit; visual labels are independent of model hints.
export const labelsSha256 = "7cf368c73d54924661c6a9cad6be9747bfa10def8ea81a6ece66292c84ab9f92";
export const frozenLabels = {
  "version": "r43-culling-labels-v1",
  "frozenAt": "2026-11-28T17:43:56.701Z",
  "reviewer": "Codex逐图视觉标注；单一标注者，无独立人类复核",
  "scope": "8张既有许可实拍、13张可见人脸、26个眼位；先冻结标签后修改产品。开发集，不是独立测试集或人群准确率。",
  "sideConvention": "有模型人脸按画面从左到右；无模型脸另列可见眼/不可见眼位置说明",
  "labelRecords": [
    {
      "file": "closed-eyes-hat.jpg",
      "faceId": "face-1",
      "eyes": [
        "CLOSED",
        "CLOSED"
      ],
      "reason": "原图双眼睑贴合、无可见虹膜/眼白；仰头、帽檐阴影仍能辨认闭合。"
    },
    {
      "file": "closed-eyes-event.jpg",
      "faceId": "face-1",
      "eyes": [
        "UNKNOWN",
        "UNKNOWN"
      ],
      "reason": "浓眼妆、假睫毛遮住睑缘，眯眼与完全闭合无法可靠区分；不依据文件名定标签。"
    },
    {
      "file": "closed-eyes-color.jpg",
      "faceId": "face-1",
      "eyes": [
        "CLOSED",
        "CLOSED"
      ],
      "reason": "两眼眼睑完整闭合；偏侧姿态不妨碍原图视觉判断。"
    },
    {
      "file": "group-four.jpg",
      "faceId": "face-1",
      "eyes": [
        "OPEN",
        "OPEN"
      ],
      "reason": "虽有蓝色反光镜片，两侧仍可辨认眼白与虹膜、上下睑间隙。"
    },
    {
      "file": "group-four.jpg",
      "faceId": "face-2",
      "eyes": [
        "OPEN",
        "OPEN"
      ],
      "reason": "无眼镜，双眼眼白与虹膜清楚可见。"
    },
    {
      "file": "group-four.jpg",
      "faceId": "face-3",
      "eyes": [
        "UNKNOWN",
        "UNKNOWN"
      ],
      "reason": "绿色镜片反射掩盖眼球和睑缘；无法确认实际开闭。"
    },
    {
      "file": "group-four.jpg",
      "faceId": "face-4",
      "eyes": [
        "UNKNOWN",
        "UNKNOWN"
      ],
      "reason": "背景小脸、镜框和模糊共同遮蔽眼睑；不足以辨认闭合或眯眼。"
    },
    {
      "file": "group-four.jpg",
      "faceId": "face-5",
      "eyes": [
        "UNKNOWN",
        "UNKNOWN"
      ],
      "reason": "背景小脸与模糊，眼区有效细节不足。"
    },
    {
      "file": "group-four.jpg",
      "faceId": "face-6",
      "eyes": [
        "OPEN",
        "OPEN"
      ],
      "reason": "透明镜片内双眼可见虹膜和睑间开口；轻微模糊仍可判开眼。"
    },
    {
      "file": "singer.jpg",
      "faceId": "face-1",
      "eyes": [
        "CLOSED",
        "UNKNOWN"
      ],
      "reason": "画面左眼贴合可辨；画面右眼受强侧脸、鼻梁及仰头遮蔽。左眼仍计为漏报，不能因模型拒绝改成UNKNOWN。"
    },
    {
      "file": "closed-eyes-mono.jpg",
      "faceId": null,
      "eyes": [
        "CLOSED",
        "UNKNOWN"
      ],
      "reason": "半脸照片中的可见眼明确闭合，另一眼在画外。未检出人脸仍记录一只闭眼漏检。",
      "sideConvention": "左为该照片唯一可见眼，右为画外眼；无模型人脸可匹配"
    },
    {
      "file": "profile-man.jpg",
      "faceId": null,
      "eyes": [
        "UNKNOWN",
        "UNKNOWN"
      ],
      "reason": "严重侧脸与眼镜，近眼开口不可清楚辨认，远眼在遮挡侧。"
    },
    {
      "file": "profile-woman.jpg",
      "faceId": null,
      "eyes": [
        "OPEN",
        "UNKNOWN"
      ],
      "reason": "侧脸近眼可辨认虹膜和睑间开口，远眼不可见。",
      "sideConvention": "左为该照片唯一可见眼，右为隐藏眼；无模型人脸可匹配"
    }
  ],
  "sources": [
    {
      "file": "closed-eyes-hat.jpg",
      "localPath": "verification/r25-samples/closed-eyes-hat.jpg",
      "sha256": "75f858866d81aafa81bc60b41a21d6e68e021a67fa81792dc321e9953f9732ae",
      "license": "CC BY-SA 3.0",
      "author": "John Snape",
      "pageUrl": "https://commons.wikimedia.org/wiki/File:Jennifer_Grayscale_Hat_Pose_Half_Smile.jpg",
      "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0"
    },
    {
      "file": "closed-eyes-event.jpg",
      "localPath": "verification/r25-samples/closed-eyes-event.jpg",
      "sha256": "42b2dc81c7612ae7d555531b3dd189bb4b53ba3ef065cec9a521f0ec3a2b5c4f",
      "license": "CC BY-SA 2.0",
      "author": "Viktor Grabach",
      "pageUrl": "https://commons.wikimedia.org/wiki/File:TatjanaGsell_20a_513.jpg",
      "licenseUrl": "https://creativecommons.org/licenses/by-sa/2.0"
    },
    {
      "file": "closed-eyes-mono.jpg",
      "localPath": "verification/r25-samples/closed-eyes-mono.jpg",
      "sha256": "cb0b1f0b64ae348790d18db74c953a389f9b0422ebea53dfd12efd1bbfe10d5f",
      "license": "CC0",
      "author": "pixabay user 422694",
      "pageUrl": "https://commons.wikimedia.org/wiki/File:Woman_eyes_closed_sad.jpg",
      "licenseUrl": "http://creativecommons.org/publicdomain/zero/1.0/deed.en"
    },
    {
      "file": "closed-eyes-color.jpg",
      "localPath": "verification/r25-samples/closed-eyes-color.jpg",
      "sha256": "1b8145933b1f972e82d507e2916ef8349ac74e444e76fc3c624cde001abce045",
      "license": "CC BY-SA 3.0",
      "author": "Adam Jones, Ph.D.",
      "pageUrl": "https://commons.wikimedia.org/wiki/File:Radiant_Young_Woman_with_Eyes_Closed_-_Skopje_-_Macedonia.jpg",
      "licenseUrl": "https://creativecommons.org/licenses/by-sa/3.0"
    },
    {
      "file": "profile-man.jpg",
      "localPath": "verification/r25-samples/profile-man.jpg",
      "sha256": "add90efb74644a3e2446b09c18491db7c475d981f8acd4aba312d8c7ee088429",
      "license": "CC BY-SA 4.0",
      "author": "Robert Meyer",
      "pageUrl": "https://commons.wikimedia.org/wiki/File:20130911_Roberts_profil_stor.jpg",
      "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
    },
    {
      "file": "profile-woman.jpg",
      "localPath": "verification/r25-samples/profile-woman.jpg",
      "sha256": "6dd97814f58176071b8409d52e37379df669758c57d2f4244881b68e46055b69",
      "license": "CC BY-SA 4.0",
      "author": "Mozel W.",
      "pageUrl": "https://commons.wikimedia.org/wiki/File:Snjezana_Kordic5.jpg",
      "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0"
    },
    {
      "file": "group-four.jpg",
      "localPath": "verification/r25-samples/group-four.jpg",
      "sha256": "a1f3eac238b4ec75937e6590f859c9b0c1b9e09f507b41d786594234a68c5c4c",
      "license": "CC BY 4.0",
      "author": "Abiba Pauline",
      "pageUrl": "https://commons.wikimedia.org/wiki/File:Avec_Florence,_Eliane_et_Fatou.jpg",
      "licenseUrl": "https://creativecommons.org/licenses/by/4.0"
    },
    {
      "file": "singer.jpg",
      "localPath": "verification/r25-samples/singer.jpg",
      "sha256": "34638f88b00fe60ddf2f755ca024b7d300f0f4d928290b53aaa59354e6fda0aa",
      "license": "Public domain",
      "author": "U.S. Department of Agriculture\n\nBob Nichols/Photographer/Office of Communications-Photography Services Center",
      "pageUrl": "https://commons.wikimedia.org/wiki/File:20170427-OSEC-PJK-0410_(33927171360).jpg",
      "licenseUrl": ""
    }
  ],
  "reviewedImages": [
    "verification/r25-samples/closed-eyes-hat.jpg",
    "verification/r25-samples/closed-eyes-event.jpg",
    "verification/r25-samples/closed-eyes-color.jpg",
    "verification/r25-samples/closed-eyes-mono.jpg",
    "verification/r25-samples/profile-man.jpg",
    "verification/r25-samples/profile-woman.jpg",
    ".run/r43-culling-f64be044-635a-4b66-a7b6-0916c0d2d6c4/crops/closed-eyes-event-face-1.png",
    ".run/r43-culling-f64be044-635a-4b66-a7b6-0916c0d2d6c4/crops/group-four-face-1.png",
    ".run/r43-culling-f64be044-635a-4b66-a7b6-0916c0d2d6c4/crops/group-four-face-2.png",
    ".run/r43-culling-f64be044-635a-4b66-a7b6-0916c0d2d6c4/crops/group-four-face-3.png",
    ".run/r43-culling-f64be044-635a-4b66-a7b6-0916c0d2d6c4/crops/group-four-face-4.png",
    ".run/r43-culling-f64be044-635a-4b66-a7b6-0916c0d2d6c4/crops/group-four-face-5.png",
    ".run/r43-culling-f64be044-635a-4b66-a7b6-0916c0d2d6c4/crops/group-four-face-6.png",
    ".run/r43-culling-f64be044-635a-4b66-a7b6-0916c0d2d6c4/crops/singer-face-1.png"
  ],
  "excluded": "未打开r25-samples/contact.jpg或任何裸体排除素材；不遍历/解码白名单之外图像"
};
