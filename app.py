
from flask import Flask, jsonify, render_template

from config import Config


def create_app():
    app = Flask(
        __name__,
        template_folder="frontend/templates",
        static_folder="frontend/static"
    )

    app.config.from_object(Config)

    @app.route("/")
    def home():
        return render_template("index.html")

    @app.route("/api/health")
    def health():
        return jsonify({
            "status": "success",
            "message": "Smart Research Assistant API is running"
        }), 200

    return app


app = create_app()


if __name__ == "__main__":
    app.run(
        host="127.0.0.1",
        port=5000,
        debug=app.config["DEBUG"]
    )
