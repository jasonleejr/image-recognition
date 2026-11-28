/**
 * 影像來源管理：攝影機串流或使用者上傳的圖片，兩者擇一。
 */
(function (root) {
  'use strict';

  const { media } = root.VisionCore;

  const VIDEO_CONSTRAINTS = Object.freeze({ width: { ideal: 1280 }, height: { ideal: 720 } });
  const HAVE_CURRENT_DATA = 2;
  const EMPTY_STATE = Object.freeze({ kind: 'none', stream: null, image: null, label: '', facing: '' });

  function stopTracks(stream) {
    stream.getTracks().forEach((track) => track.stop());
  }

  /**
   * @param {HTMLVideoElement} video
   * @param {{ onCameraLost?: () => void }} [options] onCameraLost：攝影機被拔除或被系統中斷時呼叫
   */
  function createSource(video, options = {}) {
    let state = EMPTY_STATE;
    /**
     * 每次切換來源就加一。開啟攝影機需要等待（權限視窗、裝置啟動），
     * 等待期間若使用者又換了來源，較舊的那次啟動會發現編號過期，自行關閉串流並退出。
     */
    let generation = 0;

    function release() {
      if (state.stream) {
        stopTracks(state.stream);
      }
      video.srcObject = null;
      state = EMPTY_STATE;
    }

    function stop() {
      generation += 1;
      release();
    }

    function watchForDisconnect(stream) {
      const track = stream.getVideoTracks()[0];
      if (!track) {
        return;
      }
      track.addEventListener('ended', () => {
        if (state.stream !== stream) {
          return;
        }
        stop();
        if (options.onCameraLost) {
          options.onCameraLost();
        }
      });
    }

    function requestStream(deviceId, facing) {
      const constraints = deviceId
        ? { ...VIDEO_CONSTRAINTS, deviceId: { exact: deviceId } }
        : { ...VIDEO_CONSTRAINTS, facingMode: facing };
      return navigator.mediaDevices.getUserMedia({ video: constraints, audio: false }).catch((error) => {
        throw new Error(media.cameraErrorMessage(error));
      });
    }

    /**
     * @param {string} [deviceId] 指定攝影機；不指定時依 facing 選前鏡頭或後鏡頭
     * @param {{ facing?: 'user'|'environment', releaseFirst?: boolean }} [options]
     *   facing：'user' 前鏡頭（對著自己）、'environment' 後鏡頭（對著眼前的東西）；只是偏好，沒有那一顆就用有的；
     *   releaseFirst：先關掉目前的攝影機再開新的（切換前後鏡頭時用：iPhone 不能同時開兩個鏡頭）
     * @returns {Promise<boolean>} true：攝影機已啟用；false：啟動途中來源已被換掉，這次啟動作廢
     */
    async function startCamera(deviceId, { facing = 'user', releaseFirst = false } = {}) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('這個瀏覽器無法使用攝影機，請改用最新版的 Chrome、Edge 或 Firefox。');
      }
      generation += 1;
      const mine = generation;
      const isStale = () => mine !== generation;

      if (releaseFirst) {
        release();
      }
      const stream = await requestStream(deviceId, facing);
      if (isStale()) {
        stopTracks(stream);
        return false;
      }
      release();
      video.srcObject = stream;
      try {
        await video.play();
      } catch (error) {
        stopTracks(stream);
        if (isStale()) {
          return false;
        }
        video.srcObject = null;
        throw new Error('攝影機畫面無法播放，請重新整理頁面後再試一次。');
      }
      if (isStale()) {
        stopTracks(stream);
        return false;
      }
      // 實際拿到的是哪一顆鏡頭（電腦的攝影機多半不回報；指定了裝置時也不猜）
      const track = stream.getVideoTracks()[0];
      const reported = track && track.getSettings ? track.getSettings().facingMode : '';
      state = { kind: 'camera', stream, image: null, label: '攝影機', facing: reported || (deviceId ? '' : facing) };
      watchForDisconnect(stream);
      return true;
    }

    /**
     * @param {HTMLImageElement} image
     * @param {string} name
     */
    function useImage(image, name) {
      generation += 1;
      release();
      state = { kind: 'image', stream: null, image, label: `圖片：${name}`, facing: '' };
    }

    /** @returns {HTMLVideoElement | HTMLImageElement | null} */
    function element() {
      if (state.kind === 'camera') {
        return video;
      }
      return state.image;
    }

    /** @returns {{ width: number, height: number } | null} */
    function size() {
      if (state.kind === 'camera') {
        return { width: video.videoWidth, height: video.videoHeight };
      }
      if (state.kind === 'image') {
        return { width: state.image.naturalWidth, height: state.image.naturalHeight };
      }
      return null;
    }

    function isReady() {
      if (state.kind === 'image') {
        return state.image.naturalWidth > 0;
      }
      return state.kind === 'camera' && video.readyState >= HAVE_CURRENT_DATA && video.videoWidth > 0;
    }

    /** @returns {Promise<MediaDeviceInfo[]>} */
    async function listCameras() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        return [];
      }
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter((device) => device.kind === 'videoinput');
    }

    function currentDeviceId() {
      const track = state.stream ? state.stream.getVideoTracks()[0] : null;
      return track ? track.getSettings().deviceId || '' : '';
    }

    return Object.freeze({
      startCamera,
      useImage,
      stop,
      element,
      size,
      isReady,
      listCameras,
      currentDeviceId,
      kind: () => state.kind,
      label: () => state.label,
      /** @returns {''|'user'|'environment'} 目前攝影機是前鏡頭還是後鏡頭；不知道就是空字串 */
      facing: () => state.facing,
    });
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { createSource });
})(self);
